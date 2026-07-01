# Healthcare Document Intelligence

AI-powered pipeline that extracts structured claims data from EOB (Explanation of Benefits) PDF documents using Groq Vision — eliminating manual data entry in healthcare Revenue Cycle Management.

## What It Does
- Reads scanned/digital EOB PDFs (any payer format)
- Converts PDF pages to images using poppler-utils
- Sends images to Groq Vision (Llama 4 Scout) for structured extraction
- Validates and inserts extracted data into PostgreSQL (rcm schema)
- Runs automatically every 5 minutes via n8n automation

## Tech Stack
`Groq Vision API` `Llama 4 Scout` `Node.js` `Express` `PostgreSQL` `n8n` `poppler-utils`

## Extracted Fields
Patient name, Member ID, Claim number, Date of service, Provider NPI, CPT/HCPCS codes, Billed/Allowed/Paid amounts, Denial codes (PR-1, CO-197, CO-16), Denial category & reason

## Results
- 100% extraction accuracy across 4 EOB document types (Paid, Denied-Eligibility, Denied-PriorAuth, Partial-Coding)
- Feeds directly into live RCM Command Center dashboard
- Part of DSY Healthcare Operations + AI Automation Portfolio
