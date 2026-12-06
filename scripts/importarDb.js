// Importa un archivo .sql usando las variables del entorno (.env)
// Uso: npm run importar -- "../base de datos/academiaEsparta.sql"
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import mysql from "mysql2/promise";

const archivoArg = process.argv[2] || path.resolve("..", "base de datos", "academiaEsparta.sql");
const ruta = path.resolve(archivoArg);
if (!fs.existsSync(ruta)) {
  console.error("No se encontró el archivo SQL:", ruta);
  process.exit(1);
}

const host = process.env.DB_HOST || "127.0.0.1";
const esLocal = ["127.0.0.1", "localhost", "::1"].includes(host.toLowerCase());
const usarSsl =
  process.env.DB_SSL !== undefined && process.env.DB_SSL !== ""
    ? ["true", "1", "si"].includes(process.env.DB_SSL.toLowerCase())
    : !esLocal;

const conn = await mysql.createConnection({
  host,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "academia",
  multipleStatements: true,
  ssl: usarSsl
    ? process.env.DB_CA_CERT
      ? { ca: process.env.DB_CA_CERT.replace(/\\n/g, "\n"), rejectUnauthorized: true }
      : { rejectUnauthorized: false }
    : undefined,
});

const sql = fs
  .readFileSync(ruta, "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/--[^\r\n]*/g, "");

try {
  await conn.query(sql);
  const [tablas] = await conn.query("SHOW TABLES");
  console.log(`Importación completada en ${host}/${process.env.DB_NAME || "academia"}. Tablas: ${tablas.length}`);
} finally {
  await conn.end();
}
