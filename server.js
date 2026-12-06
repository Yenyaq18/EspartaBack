import "dotenv/config";
import app from "./app.js";
import { probarConexion } from "./config/db.js";
import { validarConfigSegura } from "./middleware/auth.js";

validarConfigSegura();

const PORT = process.env.PORT || 3000;

app.listen(PORT, async () => {
  console.log(`Servidor corriendo en http://localhost:${PORT}`);
  try {
    await probarConexion();
    console.log("Base de datos conectada correctamente.");
  } catch (err) {
    console.error("NO se pudo conectar a la base de datos:", err.message);
    console.error("Revisa que MySQL esté activo y las variables de entorno DB_* sean correctas.");
  }
});
