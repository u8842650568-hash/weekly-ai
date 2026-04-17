import mysql, { type RowDataPacket } from "mysql2/promise";
import { env } from "./env";

export const pool = mysql.createPool({
  host: env.dbHost,
  port: env.dbPort,
  user: env.dbUser,
  password: env.dbPassword,
  database: env.dbName,
  connectionLimit: 10,
  namedPlaceholders: false
});

export async function verifyDbConnection(): Promise<void> {
  await pool.query("SELECT 1");
}

export type DbUserRow = RowDataPacket & {
  id: number;
  username: string;
  password_hash: string;
  dept_id: number | null;
  role_code: string;
};
