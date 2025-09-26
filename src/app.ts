import express, { Request, Response, NextFunction } from "express";
import { Pool, PoolClient } from "pg";
import crypto from "crypto";
import dotenv from "dotenv";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl:
    process.env.NODE_ENV === "production"
      ? { rejectUnauthorized: false }
      : false,
});

interface CreditRecordInput {
  project_name: string;
  registry: string;
  vintage: string;
  quantity: number;
}

interface CreditRecord {
  id: string;
  project_name: string;
  registry: string;
  vintage: string;
  quantity: number;
  created_at: Date;
}

interface CreditEvent {
  id: number;
  record_id: string;
  event_type: "created" | "retired";
  timestamp: Date;
}

interface CreditRecordEvents extends CreditRecord {
  status: "active" | "retired";
  events: CreditEvent[];
}

app.use(express.json());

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

async function initDatabase(): Promise<void> {
  try {
    await pool.query(`
            CREATE TABLE IF NOT EXISTS carbon_credit_records(
                id VARCHAR(16) PRIMARY KEY,
                project_name VARCHAR(255) NOT NULL,
                registry VARCHAR(255) NOT NULL,
                vintage VARCHAR(255) NOT NULL,
                quantity NUMERIC NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

    await pool.query(`
            CREATE TABLE IF NOT EXISTS credit_events(
                id SERIAL PRIMARY KEY,
                record_id VARCHAR(16) NOT NULL,
                event_type VARCHAR(10) NOT NULL,
                timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (record_id) REFERENCES carbon_credit_records(id)
            )
        `);

    await pool.query(`
            CREATE UNIQUE INDEX IF NOT EXISTS unique_retire_per_credit
            ON credit_events (record_id)
            WHERE event_type = 'retired'
        `);

    console.log("Database initalized successfully");
  } catch (error) {
    console.error("Error while initializing database:", error);
  }
}

function validateCreditInput(input: CreditRecordInput): boolean {
  if (
    !input.project_name ||
    !input.registry ||
    !input.vintage ||
    !input.quantity
  ) {
    return false;
  }
  return true;
}

//POST /records - create a new credit record

app.post("/records", async (req: Request, res: Response): Promise<void> => {
  try {
    const input = req.body;

    if (!validateCreditInput(input)) {
      res.status(400).json({ error: "Invalid input" });
      return;
    }

    const { project_name, registry, vintage, quantity } = input;

    const id = generateUniqueId(project_name, registry, vintage, quantity);

    const isExist = await pool.query(
      "SELECT * FROM carbon_credit_records WHERE id = $1",
      [id]
    );

    if (isExist.rows.length > 0) {
      res
        .status(400)
        .json({ error: "Credit record with this combination already exists" });
      return;
    }

    const client: PoolClient = await pool.connect();
    try {
      await client.query("BEGIN");

      await client.query(
        "INSERT INTO carbon_credit_records (id, project_name, registry, vintage, quantity) VALUES ($1, $2, $3, $4, $5)",
        [id, project_name, registry, vintage, quantity]
      );

      await client.query(
        "INSERT INTO credit_events (record_id, event_type) VALUES ($1, $2)",
        [id, "created"]
      );

      await client.query("COMMIT");

      res
        .status(201)
        .json({ id: id, message: "Credit record created successfully" });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("Error while creating credit record:", error);
    res.status(500).json({ error: "Failed to create credit record" });
  }
});

// POST /records/{id}/retire - retire a credit record
app.post(
  "/records/:id/retire",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      if (!id || typeof id !== "string") {
        res.status(400).json({ error: "Invalid id" });
        return;
      }

      const recordRes = await pool.query(
        "SELECT * FROM carbon_credit_records WHERE id = $1",
        [id]
      );

      if (recordRes.rows.length === 0) {
        res.status(404).json({ error: "Credit record not found" });
        return;
      }

      const client: PoolClient = await pool.connect();
      try {
        await client.query("BEGIN");

        await client.query(
          "SELECT id from carbon_credit_records WHERE id = $1",
          [id]
        );

        const isRetired = await client.query(
          `Select id from credit_events where record_id = $1 and event_type = 'retired'`,
          [id]
        );

        if (isRetired.rows.length > 0) {
          await client.query("ROLLBACK");
          res.status(400).json({ error: "Credit record already retired" });
          return;
        }

        const result = await client.query(
          "INSERT INTO credit_events (record_id, event_type) VALUES ($1, $2)",
          [id, "retired"]
        );

        await client.query("COMMIT");

        res
          .status(200)
          .json({ id: id, message: "Credit record retired successfully" });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error("Error while retiring credit record:", error);
      res.status(500).json({ error: "Failed to retire credit record" });
    }
  }
);

//GET /records/all - all records with their events
app.get("/records/all", async (req: Request, res: Response): Promise<void> => {
  try {
    const allRecords = await pool.query(
      "SELECT * FROM carbon_credit_records LEFT JOIN credit_events ON carbon_credit_records.id = credit_events.record_id"
    );
    res.json(allRecords.rows);
  } catch (error) {
    console.error("Error while getting all credit records:", error);
    res.status(500).json({ error: "Failed to get all credit records" });
  }
});

//GET /records/{id} - single record with its events

app.get("/records/:id", async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    if (!id || typeof id !== "string") {
      res.status(400).json({ error: "Invalid id" });
      return;
    }

    const recordRes = await pool.query(
      "SELECT * FROM carbon_credit_records WHERE id = $1",
      [id]
    );

    if (recordRes.rows.length === 0) {
      res.status(404).json({ error: "Credit record not found" });
      return;
    }

    const eventsRes = await pool.query(
      `SELECT * FROM credit_events WHERE record_id = $1 ORDER BY timestamp ASC`,
      [id]
    );

    const record: CreditRecord = recordRes.rows[0];
    const events: CreditEvent[] = eventsRes.rows;

    const isRetired = events.some((event) => event.event_type === "retired");

    const response: CreditRecordEvents = {
      id: record.id,
      project_name: record.project_name,
      registry: record.registry,
      vintage: record.vintage,
      quantity: record.quantity,
      created_at: record.created_at,
      status: isRetired ? "retired" : "active",
      events: events,
    };

    res.json(response);
  } catch (error) {
    console.error("Error while getting credit record:", error);
    res.status(500).json({ error: "Failed to get credit record" });
  }
});

async function startServer(): Promise<void> {
  try {
    await initDatabase();

    app.listen(PORT, () => {
      console.log(` Carbon Credit API running on port ${PORT}`);
    });
  } catch (error) {
    console.error("Failed to start server:", error);
    process.exit(1);
  }
}

startServer();

export default app;
