import express from "express";
import cors from "cors";
import apiRoutes from "./routes/api.js";

const app = express();
app.set("trust proxy", 1); // Render pone un proxy delante: así req.ip es la IP real

// CORS: en desarrollo acepta el frontend de Vite; ajusta CORS_ORIGIN en .env si lo publicas
const origenes = (process.env.CORS_ORIGIN || "http://localhost:5173").split(",").map((o) => o.trim());
app.use(
  cors({
    origin: (origin, cb) => cb(null, !origin || origenes.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)),
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.get("/", (req, res) => res.json({ ok: true, mensaje: "API Academia funcionando" }));

// Único punto de entrada de la API:  /api?action=...
app.all("/api", apiRoutes);

app.use((req, res) => res.status(404).json({ ok: false, error: "Ruta no encontrada" }));

export default app;
