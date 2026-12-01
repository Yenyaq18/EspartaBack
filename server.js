import "dotenv/config";
import app from "./app.js";
import { probarConexion } from "./config/db.js";

const PORT = process.env.PORT || 3000;

app.listen(PORT, async () => {
  console.log(`Servidor corriendo en http://localhost:${PORT}`);
  try {
    await probarConexion();
    console.log("Base de datos conectada correctamente.");
  } catch (err) {
    console.error("NO se pudo conectar a la base de datos:", err.message);
    console.error("Revisa que MySQL esté en verde en XAMPP y los datos del archivo .env");
  }
});
