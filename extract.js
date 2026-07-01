require('dotenv').config();
const Groq = require('groq-sdk');
const fs = require('fs');
const path = require('path');

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

const EXTRACTION_PROMPT = `You are a healthcare claims data extraction assistant. Look at this EOB (Explanation of Benefits) document image and extract the following fields as strict JSON only — no markdown, no explanation, just the JSON object.

Return this exact structure:
{
  "payer_name": "",
  "member_name": "",
  "member_id": "",
  "claim_number": "",
  "date_of_service": "",
  "provider_name": "",
  "provider_npi": "",
  "claim_status": "",
  "processed_date": "",
  "claim_lines": [
    {
      "cpt_code": "",
      "description": "",
      "billed": "",
      "allowed": "",
      "paid": "",
      "patient_resp": ""
    }
  ],
  "denial_category": "",
  "denial_code": "",
  "denial_reason": "",
  "total_billed": "",
  "total_allowed": "",
  "total_paid": "",
  "total_patient_resp": ""
}

If a field is not present in the document, use an empty string. Extract numbers without currency symbols where reasonable, but keep them as strings exactly as shown. Return ONLY the JSON object, nothing else.`;

async function extractFromImage(imagePath) {
  const imageBuffer = fs.readFileSync(imagePath);
  const base64Image = imageBuffer.toString('base64');

  console.log(`\nProcessing: ${path.basename(imagePath)}...`);

  const response = await groq.chat.completions.create({
    model: 'meta-llama/llama-4-scout-17b-16e-instruct',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: EXTRACTION_PROMPT },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${base64Image}` } }
        ]
      }
    ],
    temperature: 0.1,
    response_format: { type: 'json_object' }
  });

  const result = response.choices[0].message.content;
  return JSON.parse(result);
}

// Run on all 4 test images
const sampleDir = path.join(__dirname, '../sample-eobs');
const images = [
  'EOB_001_page-1.png',
  'EOB_002_page-1.png',
  'EOB_003_page-1.png',
  'EOB_004_page-1.png'
];

async function runAll() {
  const results = [];
  for (const img of images) {
    const data = await extractFromImage(path.join(sampleDir, img));
    results.push({ file: img, data });
    console.log(JSON.stringify(data, null, 2));
  }
  fs.writeFileSync('extracted_results.json', JSON.stringify(results, null, 2));
  console.log('\n✅ All 4 processed. Saved to extracted_results.json');
}

runAll().catch(err => console.error('Failed:', err.message));
