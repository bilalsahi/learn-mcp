import { Client } from "pg";

export async function withPostgresClient<T>(
  connectionString: string | undefined,
  operation: (client: Client) => Promise<T>
): Promise<T> {
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured.");
  }

  const client = new Client({ connectionString });
  client.on("error", (error: Error) => {
    console.error("PostgreSQL client connection error:", error.message);
  });

  let connected = false;
  try {
    await client.connect();
    connected = true;
    return await operation(client);
  } finally {
    if (connected) {
      await client.end();
    }
  }
}
