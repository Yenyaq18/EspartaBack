import mysql from "mysql2/promise";

export const pool = mysql.createPool({
  host: process.env.DB_HOST || "127.0.0.1",
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "academia",
  ssl: process.env.DB_HOST ? { rejectUnauthorized: false } : undefined,
  charset: "utf8mb4",
  waitForConnections: true,
  connectionLimit: 10,
  decimalNumbers: true, // DECIMAL llega como número, no como texto
  dateStrings: true, // DATE llega como "2026-10-20" (sin problemas de zona horaria)
});

export async function probarConexion() {
  const c = await pool.getConnection();
  await c.ping();
  c.release();
}

// Helpers de consulta
export async function q(sql, args = [], conn = pool) {
  const [rows] = await conn.query(sql, args);
  return rows;
}
export async function one(sql, args = [], conn = pool) {
  const rows = await q(sql, args, conn);
  return rows[0] || null;
}
export async function col(sql, args = [], conn = pool) {
  const rows = await q(sql, args, conn);
  return rows.map((r) => Object.values(r)[0]);
}