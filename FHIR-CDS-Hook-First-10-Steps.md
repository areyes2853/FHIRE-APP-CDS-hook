# FHIR App with CDS Hooks — First 10 Steps

**Goal:** Build a simple learning app using Node.js/Express (backend) and React (frontend) that listens for CDS Hook events, extracts SOAP notes from an Epic sandbox, and displays them.

---

## Step 1: Register on Epic's Open.Epic Sandbox

Before writing any code, you need access to a FHIR sandbox environment.

**What to do:**
- Go to [https://fhir.epic.com/](https://fhir.epic.com/) and create a free developer account
- Register a new application under "My Apps" → "Create"
- Choose **Provider-Facing Application** as your app context (since CDS Hooks fire during clinical workflows)
- Note down your **Non-Production Client ID** — this is what you'll use during development
- Set your redirect URI to `http://localhost:3000/callback` for local development

**Pseudocode:**
```
// No code yet — this is an admin/registration step
// You'll get back:
//   clientId = "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"  (non-production)
//   fhirBaseUrl = "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4"
```

**Recommendation:** Epic provides two Client IDs (production and non-production). Only use the non-production one for sandbox testing. Never hardcode credentials — use environment variables from the start.

---

## Step 2: Set Up Your Project Structure

Create a monorepo-style folder structure that separates the Express backend (CDS service) from the React frontend (display layer).

**What to do:**
```
FHIRE-APP-CDS-hook/
├── server/                  # Express backend — the CDS Hooks service
│   ├── package.json
│   ├── .env                 # Secrets (Client ID, FHIR base URL)
│   ├── src/
│   │   ├── index.js         # Express entry point
│   │   ├── routes/
│   │   │   └── cds-hooks.js # CDS Hook endpoints (discovery + service)
│   │   ├── services/
│   │   │   ├── fhir-client.js    # FHIR API calls
│   │   │   └── soap-extractor.js # Parse SOAP notes from FHIR resources
│   │   └── utils/
│   │       └── auth.js      # OAuth2 / SMART on FHIR token handling
│   └── ...
├── client/                  # React frontend
│   ├── package.json
│   ├── src/
│   │   ├── App.jsx
│   │   ├── components/
│   │   │   └── SoapNoteCard.jsx  # Displays a single SOAP note
│   │   └── ...
│   └── ...
└── README.md
```

**Pseudocode:**
```bash
mkdir server client
cd server && npm init -y && npm install express dotenv cors axios
cd ../client && npx create-react-app .
# or: npm create vite@latest . -- --template react
```

**Recommendation:** Use Vite instead of Create React App for the frontend — it's faster and more modern. Keep backend and frontend as separate npm projects so they can run on different ports during development.

---

## Step 3: Implement the CDS Hooks Discovery Endpoint

The CDS Hooks specification requires your service to expose a **discovery endpoint** at `GET /cds-services`. This tells the EHR (Epic) what hooks your service supports.

**What to do:**
- Create an Express route that returns a JSON list of your CDS services
- For SOAP note extraction, the most useful hook is `patient-view` (fires when a clinician opens a patient chart) or `encounter-start`

**Pseudocode:**
```javascript
// server/src/routes/cds-hooks.js

// GET /cds-services — Discovery endpoint
// Returns the list of CDS services this server offers
function handleDiscovery(request, response) {
    services = {
        "services": [
            {
                "hook": "patient-view",           // fires when chart opens
                "title": "SOAP Note Viewer",
                "description": "Extracts and displays SOAP notes for the current patient",
                "id": "soap-note-viewer",
                "prefetch": {
                    // Ask the EHR to send us these resources automatically
                    "patient": "Patient/{{context.patientId}}",
                    "encounters": "Encounter?patient={{context.patientId}}&_sort=-date&_count=5",
                    "conditions": "Condition?patient={{context.patientId}}"
                }
            }
        ]
    }
    response.json(services)
}
```

**Recommendation:** Use the `prefetch` field! It tells Epic to include FHIR resources in the hook request itself, which avoids extra API calls and speeds everything up. Request Patient, recent Encounters, and Conditions as a starting baseline.

---

## Step 4: Implement the CDS Hook Service Endpoint

When the clinician opens a patient chart, Epic will POST a request to your service endpoint at `POST /cds-services/soap-note-viewer`. Your job is to process it and return CDS Cards.

**What to do:**
- Parse the incoming hook context (which contains `patientId`, `userId`, and any `prefetch` data)
- Extract clinical data from the prefetch or make FHIR API calls
- Return one or more "cards" with SOAP note information

**Pseudocode:**
```javascript
// POST /cds-services/soap-note-viewer
function handleHookRequest(request, response) {
    // 1. Extract context from the CDS Hook request
    hookContext = request.body.context
    patientId  = hookContext.patientId
    prefetchData = request.body.prefetch   // may be null if EHR didn't send it

    // 2. Get patient data — prefer prefetch, fall back to FHIR API
    if (prefetchData AND prefetchData.patient) {
        patient = prefetchData.patient
    } else {
        patient = CALL fhirClient.getPatient(patientId)
    }

    // 3. Get encounters and conditions similarly
    encounters = prefetchData.encounters OR CALL fhirClient.getEncounters(patientId)
    conditions = prefetchData.conditions OR CALL fhirClient.getConditions(patientId)

    // 4. Build a SOAP-style summary from the FHIR data
    soapNote = soapExtractor.buildSOAPNote(patient, encounters, conditions)

    // 5. Return CDS Cards (this is what the EHR displays)
    cards = {
        "cards": [
            {
                "uuid": generateUUID(),
                "summary": "SOAP Note for " + patient.name,
                "detail": soapNote.formatted,     // Markdown-formatted SOAP note
                "indicator": "info",               // info | warning | critical
                "source": {
                    "label": "SOAP Note Viewer",
                    "url": "http://localhost:3000"
                },
                "links": [
                    {
                        "label": "View Full Note",
                        "url": "http://localhost:3000/note/" + patientId,
                        "type": "absolute"          // opens in new tab
                    }
                ]
            }
        ]
    }
    response.json(cards)
}
```

**Recommendation:** The `detail` field supports Markdown, so format your SOAP note with headers (## Subjective, ## Objective, etc.) for readability. The `links` field can point to your React frontend for a richer display.

---

## Step 5: Build the SOAP Note Extractor Logic

SOAP notes aren't stored as a single "SOAP" resource in FHIR. You need to assemble them from multiple FHIR resources. This is where the clinical mapping happens.

**What to do:**
- Map FHIR resources to SOAP sections:
  - **S (Subjective):** Patient-reported symptoms → `Condition` (category: problem-list), chief complaint from `Encounter.reasonCode`
  - **O (Objective):** Clinical findings → `Observation` (vitals, labs), `DiagnosticReport`
  - **A (Assessment):** Diagnoses → `Condition` (category: encounter-diagnosis), `Encounter.diagnosis`
  - **P (Plan):** Treatment plan → `CarePlan`, `MedicationRequest`, `ServiceRequest`

**Pseudocode:**
```javascript
// server/src/services/soap-extractor.js

function buildSOAPNote(patient, encounters, conditions, observations, carePlans) {

    latestEncounter = encounters[0]  // most recent

    // S — Subjective
    subjective = {
        chiefComplaint: latestEncounter.reasonCode[0].text,
        patientReportedSymptoms: conditions
            .filter(c => c.category == "problem-list-item")
            .map(c => c.code.text)
    }

    // O — Objective
    objective = {
        vitals: observations
            .filter(o => o.category == "vital-signs")
            .map(o => ({ name: o.code.text, value: o.valueQuantity })),
        labResults: observations
            .filter(o => o.category == "laboratory")
            .map(o => ({ name: o.code.text, value: o.valueQuantity }))
    }

    // A — Assessment
    assessment = {
        diagnoses: conditions
            .filter(c => c.category == "encounter-diagnosis")
            .map(c => ({ code: c.code.coding[0].code, display: c.code.text }))
    }

    // P — Plan
    plan = {
        medications: medicationRequests.map(m => m.medicationCodeableConcept.text),
        followUp: carePlans.map(cp => cp.description)
    }

    return { subjective, objective, assessment, plan, formatted: formatAsMarkdown(...) }
}
```

**Recommendation:** Epic's sandbox has limited test data. Not every SOAP section will be populated for every test patient. Build your extractor to gracefully handle missing fields — always check for null/undefined before accessing nested properties.

---

## Step 6: Set Up SMART on FHIR OAuth2 Authentication

Epic requires OAuth2 (SMART on FHIR) for any FHIR API calls your service makes. For a backend CDS service, you'll typically use the **Backend Services** (client credentials) flow.

**What to do:**
- Generate a public/private key pair (RSA or EC)
- Register the public key with your Epic app on open.epic
- Your server creates a signed JWT and exchanges it for an access token

**Pseudocode:**
```javascript
// server/src/utils/auth.js

// For Backend Services auth (server-to-server, no user login)
function getAccessToken(fhirBaseUrl) {
    // 1. Build a signed JWT assertion
    jwtPayload = {
        iss: process.env.CLIENT_ID,
        sub: process.env.CLIENT_ID,
        aud: fhirBaseUrl + "/oauth2/token",    // Epic's token endpoint
        jti: generateUUID(),
        exp: now() + 300                        // 5 minutes from now
    }
    signedJwt = signWithPrivateKey(jwtPayload, privateKey)

    // 2. Exchange JWT for access token
    tokenResponse = HTTP_POST(fhirBaseUrl + "/oauth2/token", {
        grant_type: "client_credentials",
        client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
        client_assertion: signedJwt
    })

    return tokenResponse.access_token
    // Token is typically valid for 5 minutes
}

// For Provider-Facing app (EHR launch, user-facing)
function handleEHRLaunch(authCode, redirectUri) {
    // Exchange authorization code for tokens
    tokenResponse = HTTP_POST(tokenEndpoint, {
        grant_type: "authorization_code",
        code: authCode,
        redirect_uri: redirectUri,
        client_id: process.env.CLIENT_ID
    })
    return { accessToken: tokenResponse.access_token, patient: tokenResponse.patient }
}
```

**Recommendation:** For learning purposes, start with the **EHR Launch** flow (authorization code) since it's easier to test with Epic's sandbox. The Backend Services flow requires key registration which adds complexity. Use the `fhirclient` npm package — it handles much of this for you.

---

## Step 7: Create the FHIR Client Service

Build a reusable service that makes authenticated FHIR API calls when prefetch data isn't available.

**What to do:**
- Create wrapper functions for each FHIR resource type you need
- Handle token refresh, errors, and pagination

**Pseudocode:**
```javascript
// server/src/services/fhir-client.js

class FHIRClient {
    constructor(baseUrl, accessToken) {
        this.baseUrl = baseUrl     // e.g., "https://fhir.epic.com/.../api/FHIR/R4"
        this.token = accessToken
    }

    // Generic FHIR resource fetcher
    function fetchResource(resourceType, params) {
        url = this.baseUrl + "/" + resourceType + "?" + encodeParams(params)
        response = HTTP_GET(url, headers: { "Authorization": "Bearer " + this.token })

        if (response.status == 401) {
            this.token = refreshToken()
            RETRY request
        }

        return response.data   // FHIR Bundle
    }

    function getPatient(patientId) {
        return HTTP_GET(this.baseUrl + "/Patient/" + patientId, authorized)
    }

    function getEncounters(patientId, count = 5) {
        return this.fetchResource("Encounter", {
            patient: patientId,
            _sort: "-date",
            _count: count
        })
    }

    function getConditions(patientId) {
        return this.fetchResource("Condition", { patient: patientId })
    }

    function getObservations(patientId, category) {
        return this.fetchResource("Observation", {
            patient: patientId,
            category: category    // "vital-signs" or "laboratory"
        })
    }

    function getCarePlans(patientId) {
        return this.fetchResource("CarePlan", { patient: patientId, status: "active" })
    }
}
```

**Recommendation:** Use the `_count` parameter to limit results and `_sort=-date` to get the most recent records first. Epic enforces rate limits, so cache tokens and avoid redundant calls. The `fhir-kit-client` npm package is a solid alternative if you don't want to build this from scratch.

---

## Step 8: Build the React Frontend

Create a simple React app that fetches the assembled SOAP note from your Express backend and displays it in a clean, readable format.

**What to do:**
- Build a `SoapNoteCard` component for each SOAP section
- Fetch data from your Express server (not directly from Epic — your backend does that)
- Support both standalone mode (for development) and embedded mode (launched from the CDS card link)

**Pseudocode:**
```jsx
// client/src/App.jsx

function App() {
    state soapNote = null
    state loading = true
    state error = null

    // Get patientId from URL params (passed from CDS card link)
    patientId = getURLParam("patientId") OR "Tbt3KuCY0B5PSrJvCu2j-PlK.aiHsu2xUjUM8bWpetXoB"
    // ↑ Epic sandbox test patient

    onMount(() => {
        TRY {
            response = FETCH("http://localhost:4000/api/soap-note/" + patientId)
            soapNote = response.data
        } CATCH (err) {
            error = err.message
        } FINALLY {
            loading = false
        }
    })

    if (loading) return <Spinner />
    if (error) return <ErrorMessage text={error} />

    return (
        <div className="app">
            <h1>SOAP Note — {soapNote.patientName}</h1>
            <p>Encounter Date: {soapNote.encounterDate}</p>

            <SoapSection title="Subjective" icon="💬" data={soapNote.subjective} />
            <SoapSection title="Objective"  icon="🔬" data={soapNote.objective} />
            <SoapSection title="Assessment" icon="📋" data={soapNote.assessment} />
            <SoapSection title="Plan"       icon="📝" data={soapNote.plan} />
        </div>
    )
}

// client/src/components/SoapSection.jsx

function SoapSection({ title, icon, data }) {
    if (!data OR isEmpty(data)) return <EmptyState title={title} />

    return (
        <div className="soap-section">
            <h2>{icon} {title}</h2>
            {data.items.map(item => (
                <div className="soap-item">
                    <strong>{item.label}:</strong> {item.value}
                </div>
            ))}
        </div>
    )
}
```

**Recommendation:** Keep the frontend dead simple for learning. Four colored cards (one per SOAP section), a patient header, and that's it. Don't over-engineer — the real complexity is on the backend and in understanding the FHIR data model.

---

## Step 9: Wire It All Together — Express API for the Frontend

Add a REST endpoint on your Express server that the React app calls. This is separate from the CDS Hooks endpoints — it's your internal API.

**What to do:**
- Add a `/api/soap-note/:patientId` route
- This route authenticates with Epic, fetches FHIR resources, runs the SOAP extractor, and returns structured JSON

**Pseudocode:**
```javascript
// server/src/routes/api.js

// GET /api/soap-note/:patientId
// Called by YOUR React frontend (not by Epic)
function getSoapNote(request, response) {
    patientId = request.params.patientId

    TRY {
        // 1. Get a FHIR access token
        token = CALL auth.getAccessToken()

        // 2. Create a FHIR client
        fhir = new FHIRClient(process.env.FHIR_BASE_URL, token)

        // 3. Fetch all needed resources in parallel
        [patient, encounters, conditions, observations, carePlans] = AWAIT Promise.all([
            fhir.getPatient(patientId),
            fhir.getEncounters(patientId),
            fhir.getConditions(patientId),
            fhir.getObservations(patientId, "vital-signs"),
            fhir.getCarePlans(patientId)
        ])

        // 4. Build the SOAP note
        soapNote = soapExtractor.buildSOAPNote(
            patient, encounters, conditions, observations, carePlans
        )

        // 5. Return to frontend
        response.json({
            patientName: patient.name[0].text,
            encounterDate: encounters[0]?.period?.start,
            subjective: soapNote.subjective,
            objective: soapNote.objective,
            assessment: soapNote.assessment,
            plan: soapNote.plan
        })

    } CATCH (error) {
        response.status(500).json({ error: error.message })
    }
}

// server/src/index.js — Main entry point
app = express()
app.use(cors())           // Allow React frontend to call
app.use(express.json())

app.use("/cds-services", cdsHooksRouter)   // CDS Hook endpoints (for Epic)
app.use("/api", apiRouter)                  // Internal API (for React frontend)

app.listen(4000)
```

**Recommendation:** Use `Promise.all` to fetch FHIR resources in parallel — it's significantly faster than sequential calls. Run Express on port 4000 and React dev server on port 3000 to avoid conflicts.

---

## Step 10: Test Against Epic's Sandbox

Now test your full stack against the Epic FHIR sandbox.

**What to do:**
1. Start your Express server on port 4000
2. Start your React app on port 3000
3. Use Epic's sandbox test patients to validate your FHIR calls
4. Test the CDS discovery endpoint manually
5. Test the full CDS Hook flow with a mock request

**Pseudocode for testing:**
```bash
# Terminal 1 — Start the backend
cd server
node src/index.js
# → Listening on http://localhost:4000

# Terminal 2 — Start the frontend
cd client
npm start
# → Running on http://localhost:3000
```

```bash
# Test 1: CDS Discovery
curl http://localhost:4000/cds-services
# Expect: JSON with your "soap-note-viewer" service listed

# Test 2: Mock a CDS Hook request
curl -X POST http://localhost:4000/cds-services/soap-note-viewer \
  -H "Content-Type: application/json" \
  -d '{
    "hook": "patient-view",
    "hookInstance": "test-123",
    "context": {
      "userId": "Practitioner/abc",
      "patientId": "Tbt3KuCY0B5PSrJvCu2j-PlK.aiHsu2xUjUM8bWpetXoB"
    },
    "prefetch": {}
  }'
# Expect: JSON with CDS Cards containing SOAP note summary

# Test 3: Frontend API
curl http://localhost:4000/api/soap-note/Tbt3KuCY0B5PSrJvCu2j-PlK.aiHsu2xUjUM8bWpetXoB
# Expect: JSON with structured SOAP note data

# Test 4: Open browser
# Navigate to http://localhost:3000 — should display SOAP note
```

**Recommendation:** Epic's sandbox patient IDs are long strings like `Tbt3KuCY0B5PSrJvCu2j-PlK.aiHsu2xUjUM8bWpetXoB`. Keep a few test IDs in a `.env.test` file. Use Postman or Thunder Client to test your CDS endpoints before connecting the React frontend. If you want to test the full EHR launch flow, look into the [SMART App Launcher](https://launch.smarthealthit.org/) — it simulates an EHR launch without needing a real Epic instance.

---

## Key Recommendations Summary

| # | Recommendation |
|---|---|
| 1 | **Start with Epic's open sandbox** at fhir.epic.com — it's free and has test data |
| 2 | **Use the `fhirclient` npm package** to simplify SMART on FHIR auth flows |
| 3 | **Lean on prefetch** in CDS Hooks to minimize API calls |
| 4 | **SOAP ≠ one FHIR resource** — you must assemble it from Patient, Encounter, Condition, Observation, CarePlan |
| 5 | **Handle missing data gracefully** — sandbox test patients won't have every field populated |
| 6 | **Use the SMART App Launcher** (launch.smarthealthit.org) for testing EHR launch flows |
| 7 | **Keep secrets in `.env`** — never commit Client IDs or private keys |
| 8 | **Read the CDS Hooks spec** at [https://cds-hooks.hl7.org/](https://cds-hooks.hl7.org/) — it's short and well-written |
| 9 | **Use FHIR R4** — Epic's sandbox supports it and it's the current standard |
| 10 | **Start simple** — get one SOAP section working end-to-end before building out all four |

---

## Useful Links

- Epic FHIR Sandbox: https://fhir.epic.com/
- CDS Hooks Specification: https://cds-hooks.hl7.org/
- SMART on FHIR: https://docs.smarthealthit.org/
- SMART App Launcher (testing): https://launch.smarthealthit.org/
- Epic Vendor Services: https://vendorservices.epic.com/
- `fhirclient` npm package: https://www.npmjs.com/package/fhirclient
