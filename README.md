# Carbon Credit Ledger API

A REST API built with Node.js and Express with Supabase Postgres DB for managing carbon credit records with immutable event logging. This system prevents double-selling by maintaining a complete audit trail of all credit operations.

## API Endpoints

### Create Record

```
POST /records - create a new credit record
```

**Request Body:**

```json
{
  "project_name": "Hydro Dam Uttarakhand",
  "registry": "GS",
  "vintage": 2019,
  "quantity": 120
}
```

**Response:**

```json
{
  "id": "b40a1cffdcda6192",
  "message": "Credit record created successfully"
}
```

### Retire Credit

```
POST /records/{id}/retire - retire a credit record
```

**Response:**

```json
{
  "id": "b40a1cffdcda6192",
  "message": "Credit record retired successfully"
}
```

### Get All Records

```
GET /records/all - all records with their events
```

**Response:**

```json
[
  {
    "id": 1,
    "project_name": "Mangrove Restoration Project",
    "registry": "VCS",
    "vintage": "2023",
    "quantity": "100",
    "created_at": "2025-09-26T13:55:46.076Z",
    "record_id": "02f912274bdad807",
    "event_type": "created",
    "timestamp": "2025-09-26T13:55:46.076Z"
  },
  {
    "id": 2,
    "project_name": "Solar Power Plant Maharashtra",
    "registry": "GS",
    "vintage": "2022",
    "quantity": "50",
    "created_at": "2025-09-26T13:56:17.262Z",
    "record_id": "70cbff6e16d820a3",
    "event_type": "created",
    "timestamp": "2025-09-26T13:56:17.262Z"
  },
  {
    "id": 3,
    "project_name": "Solar Power Plant Maharashtra",
    "registry": "GS",
    "vintage": "2022",
    "quantity": "50",
    "created_at": "2025-09-26T13:56:17.262Z",
    "record_id": "70cbff6e16d820a3",
    "event_type": "retired",
    "timestamp": "2025-09-26T13:57:03.843Z"
  }
]
```

## Get a Individual Record Details

```
GET /records/{id} - single record with its events
```

**Response:**

```json
{
  "id": "dd78cab0963b9610",
  "project_name": "Biogas Energy Punjab",
  "registry": "ACR",
  "vintage": "2020",
  "quantity": "80",
  "created_at": "2025-09-26T13:58:13.606Z",
  "status": "active",
  "events": [
    {
      "id": 5,
      "record_id": "dd78cab0963b9610",
      "event_type": "created",
      "timestamp": "2025-09-26T13:58:13.606Z"
    }
  ]
}
```

## Database Schema

### carbon_credit_records

- `id` (VARCHAR)
- `project_name` (VARCHAR)
- `registry` (VARCHAR)
- `vintage` (VARCHAR)
- `quantity` (INTEGER)
- `created_at` (TIMESTAMP)

### credit_events

- `id` (SERIAL)
- `record_id` (VARCHAR)
- `event_type` (VARCHAR)
- `timestamp` (TIMESTAMP)

## Reflection Questions

### 1. How did you design the ID so it's always the same for the same input?

```typescript
function generateUniqueId(
  project_name: string,
  registry: string,
  vintage: string,
  quantity: number
) {
  const inputstr = `${project_name}${registry}${vintage}${quantity}`;
  const hash = crypto
    .createHash("sha256")
    .update(inputstr, "utf8")
    .digest("hex");
  return hash.substring(0, 16);
}
```

I built it using a SHA-256 hash of the key fields. Since hashing is deterministic, the same input always gives the same output. I then shorten the hash to 16 characters so it’s easier to store and work with

### 2. Why did you use an event log instead of updating the record directly?

With carbon credits, you need a clear history of what’s happened. Using an event log means nothing ever gets overwritten—you can always see every action that’s been taken. That makes the system auditable, prevents double-selling, and keeps trust in the data.

### 3. If two people tried to retire the same credit at the same time, what would break?

That would trigger a race condition: both users will think the credit is still active and both will try to retires it. The result is the same credit being retired twice, which breaks the ruels.

### 4. How would you fix it?

We can stop it in two ways.

1. At the database level, add a unique constraint so a credit can only have one retirement event.

```sql
Alter Table credit_events
Add CONSTRAINT unique_retirement
UNIQUE (record_id, event_type)
Where event_type = 'retired';
```

2. At the application level, use a transaction with row locking so only one process can retire the credit at a time.

```typescript
async function retireCredit(recordId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const record = await client.query(
      "Select * FROM carbon_credit_records where id = $1 FOR UPDATE",
      [recordId]
    );
    const retirement = await client.query(
      "Select id FROM credit_events where record_id = $1 AND event_type = $2",
      [recordId, "retired"]
    );

    if (retirement.rows.length > 0) {
      throw new Error("Credit already retired");
    }
    await client.query(
      "Insert into credit_events (record_id, event_type) values ($1, $2)",
      [recordId, "retired"]
    );

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
```
