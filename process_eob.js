require('dotenv').config();
const Groq = require('groq-sdk');
const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
const pool = new Pool({
  host: process.env.DB_HOST, port: process.env.DB_PORT,
  database: process.env.DB_NAME, user: process.env.DB_USER,
  password: process.env.DB_PASSWORD
});

const INCOMING = '/root/document-intel/incoming';
const PROCESSED = '/root/document-intel/processed';

const EXTRACTION_PROMPT = `You are a healthcare claims data extraction assistant. Look at this EOB document image and extract fields as strict JSON only.
Return this exact structure:
{
  "payer_name": "", "member_name": "", "member_id": "", "claim_number": "",
  "date_of_service": "", "provider_name": "", "provider_npi": "", "claim_status": "",
  "processed_date": "",
  "claim_lines": [{ "cpt_code": "", "description": "", "billed": "", "allowed": "", "paid": "", "patient_resp": "" }],
  "denial_category": "", "denial_code": "", "denial_reason": "",
  "total_billed": "", "total_allowed": "", "total_paid": "", "total_patient_resp": ""
}
If a field is missing, use empty string. Keep numbers as strings without currency symbols. Return ONLY the JSON object.`;

function cleanNumber(val) {
  if (!val) return 0;
  const n = parseFloat(String(val).replace(/[^0-9.-]/g, ''));
  return isNaN(n) ? 0 : n;
}

async function extractFromImage(imagePath) {
  const base64Image = fs.readFileSync(imagePath).toString('base64');
  const response = await groq.chat.completions.create({
    model: 'meta-llama/llama-4-scout-17b-16e-instruct',
    messages: [{ role: 'user', content: [
      { type: 'text', text: EXTRACTION_PROMPT },
      { type: 'image_url', image_url: { url: `data:image/png;base64,${base64Image}` } }
    ]}],
    temperature: 0.1,
    response_format: { type: 'json_object' }
  });
  return JSON.parse(response.choices[0].message.content);
}

async function getOrCreatePatient(client, name, insuranceId, payerName) {
  const existing = await client.query('SELECT patient_id FROM rcm.patients WHERE insurance_id = $1', [insuranceId]);
  if (existing.rows.length > 0) return existing.rows[0].patient_id;
  const result = await client.query(
    `INSERT INTO rcm.patients (patient_name, insurance_id, payer_name) VALUES ($1,$2,$3) RETURNING patient_id`,
    [name, insuranceId, payerName]);
  return result.rows[0].patient_id;
}

async function getOrCreateProvider(client, name, npi) {
  const existing = await client.query('SELECT provider_id FROM rcm.providers WHERE npi = $1', [npi]);
  if (existing.rows.length > 0) return existing.rows[0].provider_id;
  const result = await client.query(
    `INSERT INTO rcm.providers (provider_name, npi) VALUES ($1,$2) RETURNING provider_id`, [name, npi]);
  return result.rows[0].provider_id;
}

function mapStatus(status) {
  const s = (status || '').toLowerCase();
  if (s.includes('denied')) return 'denied';
  if (s.includes('partial')) return 'partial';
  if (s.includes('paid')) return 'paid';
  return 'submitted';
}

async function insertClaim(client, d) {
  const existing = await client.query(
    'SELECT claim_id FROM rcm.claims WHERE claim_number = $1 OR claim_number LIKE $2',
    [d.claim_number, `${d.claim_number}-L%`]
  );
  if (existing.rows.length > 0) {
    console.log(`⚠️  ${d.claim_number} already exists in DB — skipping insert (file will still be archived)`);
    return;
  }

  const patientId = await getOrCreatePatient(client, d.member_name, d.member_id, d.payer_name);
  const providerId = await getOrCreateProvider(client, d.provider_name, d.provider_npi);
  const status = mapStatus(d.claim_status);
  const lines = d.claim_lines && d.claim_lines.length > 0 ? d.claim_lines : [{}];
  const insertedIds = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const claimNumber = lines.length > 1 ? `${d.claim_number}-L${i + 1}` : d.claim_number;
    const result = await client.query(
      `INSERT INTO rcm.claims (patient_id, provider_id, claim_number, service_date, submission_date,
        payer_name, claim_status, billed_amount, allowed_amount, paid_amount, patient_liability, cpt_code)
       VALUES ($1,$2,$3,$4,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (claim_number) DO NOTHING RETURNING claim_id`,
      [patientId, providerId, claimNumber, d.date_of_service, d.payer_name, status,
       cleanNumber(line.billed), cleanNumber(line.allowed), cleanNumber(line.paid),
       cleanNumber(line.patient_resp), line.cpt_code || null]);
    if (result.rows.length > 0) insertedIds.push({ id: result.rows[0].claim_id, line });
  }

  if (d.denial_code) {
    for (const { id, line } of insertedIds) {
      const wasDenied = cleanNumber(line.paid) === 0 && cleanNumber(line.allowed) === 0;
      if (wasDenied) {
        await client.query(
          `INSERT INTO rcm.denials (claim_id, denial_date, denial_code, denial_reason, denial_category)
           VALUES ($1,$2,$3,$4,$5)`,
          [id, d.processed_date, d.denial_code, (d.denial_reason || '').slice(0, 200), d.denial_category]);
      }
    }
  }
  console.log(`✅ ${d.claim_number} — ${lines.length} line(s), status: ${status}`);
}

async function run() {
  const files = fs.readdirSync(INCOMING).filter(f => f.toLowerCase().endsWith('.pdf'));
  if (files.length === 0) {
    console.log('No new PDFs in incoming/. Nothing to do.');
    return;
  }

  const client = await pool.connect();
  try {
    for (const file of files) {
      const pdfPath = path.join(INCOMING, file);
      const baseName = path.basename(file, '.pdf');
      console.log(`\nProcessing ${file}...`);

      // Convert PDF to PNG
      execSync(`pdftoppm -png -r 150 "${pdfPath}" "${INCOMING}/${baseName}"`);
      const pngPath = `${INCOMING}/${baseName}-1.png`;

      // Extract
      const data = await extractFromImage(pngPath);

      // Insert
      await insertClaim(client, data);

      // Move PDF and cleanup PNG
      fs.renameSync(pdfPath, path.join(PROCESSED, file));
      if (fs.existsSync(pngPath)) fs.unlinkSync(pngPath);
    }
    console.log('\n🎉 Batch complete.');
  } catch (err) {
    console.error('Processing failed:', err.message);
  } finally {
    client.release();
    await pool.end();
  }
}

run();
