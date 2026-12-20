import express from "express";
import cors from "cors";
import compression from "compression";
import multer from "multer";
import apiRoutes from "./routes/api.js";
import { securityHeaders, noStoreHeaders } from "./middleware/security.js";
import { ApiError, esProduccion, usuarioDeRequest } from "./middleware/auth.js";
import { probarConexion } from "./config/db.js";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1); // Render pone un proxy delante: así req.ip es la IP real
app.use(securityHeaders);
app.use(compression());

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

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

async function parsearMultipartSiAplica(req, res, next) {
  if (!req.is("multipart/form-data")) return next();
  try {
    await usuarioDeRequest(req);
  } catch (err) {
    return res.status(err instanceof ApiError ? err.status : 401).json({
      ok: false,
      error: err instanceof ApiError ? err.message : "Debes iniciar sesión.",
    });
  }
  upload.single("archivo")(req, res, (err) => {
    if (!err) return next();
    const msg =
      err.code === "LIMIT_FILE_SIZE"
        ? "El archivo supera el tamaño máximo permitido (25 MB)."
        : "No se pudo procesar el archivo subido.";
    return res.status(400).json({ ok: false, error: msg });
  });
}

// Único punto de entrada de la API:  /api?action=...
app.get("/api", noStoreHeaders, apiRoutes);
app.post("/api", noStoreHeaders, parsearMultipartSiAplica, apiRoutes);

app.use((req, res) => res.status(404).json({ ok: false, error: "Ruta no encontrada" }));

export default app;
