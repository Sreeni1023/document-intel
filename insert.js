require('dotenv').config();
const { Pool } = require('pg');
const fs = require('fs');

const pool = new Pool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: process.env.DB_PORT || 5432,
  database: process.env.DB_NAME || 'sreeniverse_db',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD
});

function cleanNumber(val) {
  if (!val) return 0;
  const n = parseFloat(String(val).replace(/[^0-9.-]/g, ''));
  return isNaN(n) ? 0 : n;
}

async function getOrCreatePatient(client, name, insuranceId, payerName) {
  const existing = await client.query(
    'SELECT patient_id FROM rcm.patients WHERE insurance_id = $1', [insuranceId]
  );
  if (existing.rows.length > 0) return existing.rows[0].patient_id;

  const result = await client.query(
    `INSERT INTO rcm.patients (patient_name, insurance_id, payer_name)
     VALUES ($1, $2, $3) RETURNING patient_id`,
    [name, insuranceId, payerName]
  );
  return result.rows[0].patient_id;
}

async function getOrCreateProvider(client, name, npi) {
  const existing = await client.query(
    'SELECT provider_id FROM rcm.providers WHERE npi = $1', [npi]
  );
  if (existing.rows.length > 0) return existing.rows[0].provider_id;

  const result = await client.query(
    `INSERT INTO rcm.providers (provider_name, npi)
     VALUES ($1, $2) RETURNING provider_id`,
    [name, npi]
  );
  return result.rows[0].provider_id;
}

function mapStatus(status) {
  const s = (status || '').toLowerCase();
  if (s.includes('denied')) return 'denied';
  if (s.includes('partial')) return 'partial';
  if (s.includes('paid')) return 'paid';
  return 'submitted';
}

async function insertExtractedClaim(client, record) {
  const d = record.data;
  const patientId = await getOrCreatePatient(client, d.member_name, d.member_id, d.payer_name);
  const providerId = await getOrCreateProvider(client, d.provider_name, d.provider_npi);
  const status = mapStatus(d.claim_status);

  const lines = d.claim_lines && d.claim_lines.length > 0 ? d.claim_lines : [{}];
  const insertedClaimIds = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const claimNumber = lines.length > 1 ? `${d.claim_number}-L${i + 1}` : d.claim_number;

    const result = await client.query(
      `INSERT INTO rcm.claims
        (patient_id, provider_id, claim_number, service_date, submission_date,
         payer_name, claim_status, billed_amount, allowed_amount, paid_amount,
         patient_liability, cpt_code)
       VALUES ($1,$2,$3,$4,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (claim_number) DO NOTHING
       RETURNING claim_id`,
      [
        patientId, providerId, claimNumber, d.date_of_service,
        d.payer_name, status,
        cleanNumber(line.billed), cleanNumber(line.allowed),
        cleanNumber(line.paid), cleanNumber(line.patient_resp),
        line.cpt_code || null
      ]
    );
    if (result.rows.length > 0) insertedClaimIds.push(result.rows[0].claim_id);
  }

// Insert denial record ONLY for lines that were actually denied (paid=0 AND allowed=0)
  if (d.denial_code) {
    for (let i = 0; i < insertedClaimIds.length; i++) {
      const line = lines[i];
      const wasLineDenied = cleanNumber(line.paid) === 0 && cleanNumber(line.allowed) === 0;
      if (wasLineDenied) {
        await client.query(
          `INSERT INTO rcm.denials (claim_id, denial_date, denial_code, denial_reason, denial_category)
           VALUES ($1, $2, $3, $4, $5)`,
          [insertedClaimIds[i], d.processed_date, d.denial_code, (d.denial_reason || '').slice(0, 200), d.denial_category]
        );
      }
    }
  }

  console.log(`✅ ${d.claim_number} — ${lines.length} line(s) inserted, status: ${status}`);
}

async function run() {
  const results = JSON.parse(fs.readFileSync('extracted_results.json', 'utf8'));
  const client = await pool.connect();
  try {
    for (const record of results) {
      await insertExtractedClaim(client, record);
    }
    console.log('\n🎉 All extracted claims inserted into rcm.claims');
  } catch (err) {
    console.error('Insert failed:', err.message);
  } finally {
    client.release();
    await pool.end();
  }
}

run();
