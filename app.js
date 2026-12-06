import express from "express";
import cors from "cors";
import apiRoutes from "./routes/api.js";
import { securityHeaders } from "./middleware/security.js";
import { esProduccion } from "./middleware/auth.js";
import { probarConexion } from "./config/db.js";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1); // Render pone un proxy delante: así req.ip es la IP real
app.use(securityHeaders);

const normalizarOrigen = (o) => String(o || "").trim().replace(/\/+$/, "");
const origenPorDefecto = esProduccion() ? "https://esparta.onrender.com" : "http://localhost:5173";
const origenes = (process.env.CORS_ORIGIN || origenPorDefecto)
  .split(",")
  .map(normalizarOrigen)
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      const limpio = normalizarOrigen(origin);
      const esLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(limpio);
      const permitido = origenes.includes(limpio) || (!esProduccion() && esLocalhost);
      cb(null, permitido);
    },
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);
app.use(express.json({ limit: "256kb" }));
app.use(express.urlencoded({ extended: true, limit: "256kb" }));

app.get("/", (req, res) => res.json({ ok: true, mensaje: "API Academia funcionando" }));

app.get("/health", async (req, res) => {
  try {
    const { faltantes } = await probarConexion();
    if (faltantes.length) {
      return res.status(503).json({ ok: false, db: "faltan_tablas" });
    }
    res.json({ ok: true, db: "conectada" });
  } catch (err) {
    res.status(503).json({ ok: false, db: "error", code: err.code || "DB_ERROR" });
  }
});

// Único punto de entrada de la API:  /api?action=...
app.get("/api", apiRoutes);
app.post("/api", apiRoutes);

app.use((req, res) => res.status(404).json({ ok: false, error: "Ruta no encontrada" }));

export default app;
