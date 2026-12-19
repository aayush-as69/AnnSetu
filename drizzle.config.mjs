import "dotenv/config";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set (see .env.example)");

const config = {
  dialect: "postgresql",
  schema: "./src/db/schema.js",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL },
};
export default config;
