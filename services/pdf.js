import PDFDocument from "pdfkit";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { one } from "../config/db.js";
import { ApiError } from "../middleware/auth.js";
import { str, alumnoPorNombre, idDe, notasDeAlumno, asistenciaDeAlumno } from "./utils.js";
import { datosNotasBim, exigirCursoYSalon, exigirSalon } from "./profesor.js";

const NAVY = "#0F172A", SLATE = "#64748B", LINE = "#E2E8F0", BLUE = "#2563EB";
const colorNota = (n) => (n === null || n === undefined || n === "" || isNaN(n) ? SLATE : n < 11 ? "#B91C1C" : n >= 16 ? "#0369A1" : "#15803D");
const fmt = (n) => (n === null || n === undefined ? "--" : String(n));
const hoy = () => new Date().toLocaleDateString("es-PE", { day: "2-digit", month: "long", year: "numeric" });

function crearPdf(opciones, dibujar) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true, ...opciones });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    Promise.resolve(dibujar(doc))
      .then(() => {
        // pie de página con numeración
        const rango = doc.bufferedPageRange();
        for (let i = 0; i < rango.count; i++) {
          doc.switchToPage(i);
          doc.fontSize(8).fillColor(SLATE).text(`Academia · Emitido el ${hoy()}`, 40, doc.page.height - 55, {
            width: doc.page.width - 80, align: "center", lineBreak: false,
          });
        }
        doc.end();
      })
      .catch(reject);
  });
}

function encabezado(doc, titulo, subtitulo) {
  const w = doc.page.width - 80;
  doc.rect(40, 36, w, 54).fill(NAVY);
  const logoBackend = fileURLToPath(new URL("../assets/academia-logo.png", import.meta.url));
  const logoFrontend = fileURLToPath(new URL("../../frontend/src/assets/academia-logo.png", import.meta.url));
  const logoPath = existsSync(logoBackend) ? logoBackend : existsSync(logoFrontend) ? logoFrontend : null;
  if (logoPath) {
    doc.image(logoPath, 50, 43, { width: 40, height: 40, fit: [40, 40] });
  }
  doc.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(17).text(titulo, 100, 48, { width: w - 76 });
  if (subtitulo) doc.font("Helvetica").fontSize(9.5).fillColor("#CBD5E1").text(subtitulo, 100, 70, { width: w - 76 });
  doc.fillColor(NAVY);
  return 108;
}

// Tabla con salto de página automático. cols: [{t: título, w: ancho, a: alineación}]. filas: [[{v, color, bold}|texto]]
function tabla(doc, x, y, cols, filas, { alto = 22, tamano = 9, permitirSalto = true } = {}) {
  const ancho = cols.reduce((s, c) => s + c.w, 0);
  const limite = () => doc.page.height - doc.page.margins.bottom - 20;
  const cabecera = () => {
    doc.rect(x, y, ancho, alto).fill("#F1F5F9");
    let cx = x;
    doc.font("Helvetica-Bold").fontSize(tamano).fillColor(NAVY);
    for (const c of cols) {
      doc.text(c.t, cx + 5, y + (alto - tamano) / 2 - 1, { width: c.w - 10, height: tamano + 2, align: c.a || "left", lineBreak: false, ellipsis: true });
      cx += c.w;
    }
    y += alto;
  };
  cabecera();
  filas.forEach((fila, i) => {
    if (y + alto > limite()) {
      if (!permitirSalto) return;
      doc.addPage();
      y = doc.page.margins.top;
      cabecera();
    }
    if (i % 2) doc.rect(x, y, ancho, alto).fill("#FAFAFA");
    let cx = x;
    cols.forEach((c, j) => {
      const celda = typeof fila[j] === "object" && fila[j] !== null ? fila[j] : { v: fila[j] };
      doc.font(celda.bold ? "Helvetica-Bold" : "Helvetica").fontSize(tamano).fillColor(celda.color || NAVY);
      doc.text(String(celda.v ?? ""), cx + 5, y + (alto - tamano) / 2 - 1, { width: c.w - 10, height: tamano + 2, align: c.a || "left", lineBreak: false, ellipsis: true });
      cx += c.w;
    });
    doc.moveTo(x, y + alto).lineTo(x + ancho, y + alto).strokeColor(LINE).lineWidth(0.5).stroke();
    y += alto;
  });
  return y;
}

// ---------------- 1) INFORME / BOLETA DE UN ALUMNO ----------------
export async function pdfInforme(p, user) {
  let alumno;
  if (user.role === "estudiante") alumno = await one("SELECT a.id, a.nombre, a.tutor, a.salon_id, s.nombre salon FROM alumnos a JOIN salones s ON s.id=a.salon_id WHERE a.id=?", [user.id]);
  else {
    const id = await alumnoPorNombre(p.alumno, p.salon);
    alumno = await one("SELECT a.id, a.nombre, a.tutor, a.salon_id, s.nombre salon FROM alumnos a JOIN salones s ON s.id=a.salon_id WHERE a.id=?", [id]);
    if (user.role === "admin") await exigirSalon(user, alumno.salon_id);
  }
  const bim = str(p.bimestre).toUpperCase();
  await idDe("bimestres", bim, "Bimestre no existe.");
  const periodo = (await notasDeAlumno(alumno.id)).find((b) => b.nombre === bim) || { cursos: [] };
  const asist = (await asistenciaDeAlumno(alumno.id)).resumen;

  const buffer = await crearPdf({}, (doc) => {
    let y = encabezado(doc, "Informe académico", `${bim} · 2026`);
    doc.font("Helvetica-Bold").fontSize(14).fillColor(NAVY).text(alumno.nombre, 40, y + 2, { width: 515 });
    doc.font("Helvetica").fontSize(9).fillColor(SLATE).text(`Salón ${alumno.salon}${alumno.tutor ? ` · Tutor: ${alumno.tutor}` : ""}`, 40, y + 20);
    y += 42;

    const finales = periodo.cursos.map((c) => c.promedios.FINAL).filter((n) => n !== null);
    const general = finales.length ? Math.round((finales.reduce((a, b) => a + b, 0) / finales.length) * 10) / 10 : null;
    doc.roundedRect(40, y, 515, 38, 6).fill("#F8FAFC");
    doc.fillColor(SLATE).font("Helvetica").fontSize(8).text("PROMEDIO GENERAL", 56, y + 7);
    doc.fillColor(colorNota(general)).font("Helvetica-Bold").fontSize(17).text(fmt(general), 56, y + 17);
    doc.fillColor(SLATE).font("Helvetica").fontSize(8).text("ASISTENCIA", 240, y + 7);
    doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(10).text(
      asist.total ? `${asist.pct_asist}%  (P: ${asist.P}  T: ${asist.T}  A: ${asist.A})` : "Sin registros", 240, y + 18);
    y += 48;

    const cols = [
      { t: "Curso", w: 175 },
      { t: "PC", w: 55, a: "center" },
      { t: "Tarea", w: 55, a: "center" },
      { t: "Actitud", w: 60, a: "center" },
      { t: "Examen", w: 60, a: "center" },
      { t: "Promedio", w: 60, a: "center" },
    ];
    const filas = periodo.cursos.map((c) => [
      c.curso,
      ...["PC", "TAREA", "ACTITUD", "EXAMEN"].map((t) => ({
        v: fmt(c.promedios[t]),
        color: colorNota(c.promedios[t]),
      })),
      { v: fmt(c.promedios.FINAL), color: colorNota(c.promedios.FINAL), bold: true },
    ]);
    if (!filas.length) doc.fillColor(SLATE).fontSize(10).text("Aún no hay notas registradas en este bimestre.", 40, y);
    else y = tabla(doc, 40, y, cols, filas, { alto: 17, tamano: 8, permitirSalto: false });

    if (str(p.observacion)) {
      y += 10;
      doc.font("Helvetica-Bold").fontSize(9).fillColor(NAVY).text("Observaciones", 40, y);
      doc.font("Helvetica").fontSize(9).fillColor("#334155").text(str(p.observacion).slice(0, 220), 40, y + 12, { width: 515, height: 22, ellipsis: true });
      y = doc.y;
    }
    y = doc.page.height - 92;
    doc.moveTo(70, y).lineTo(230, y).moveTo(365, y).lineTo(525, y).strokeColor(SLATE).lineWidth(0.7).stroke();
    doc.font("Helvetica").fontSize(9).fillColor(SLATE).text("Tutor(a)", 70, y + 5, { width: 160, align: "center" }).text("Dirección", 365, y + 5, { width: 160, align: "center" });
  });
  return { pdf: buffer, nombre: `Informe_${alumno.nombre.replace(/\s+/g, "_")}_${bim.replace(/\s+/g, "")}.pdf` };
}

// ---------------- 2) REGISTRO DE NOTAS DE UN CURSO (profesor / director) ----------------
export async function pdfRegistro(p, user) {
  const bim = str(p.bimestre).toUpperCase(), salon = str(p.salon), curso = str(p.curso);
  if (user?.role === "admin") {
    await exigirCursoYSalon(
      user,
      await idDe("cursos", curso, "Curso no existe."),
      await idDe("salones", salon, "Salón no existe.")
    );
  }
  const data = await datosNotasBim(bim, salon, curso);
  const alumnos = Object.keys(data.notas);
  const prom = (vals) => {
    const n = vals.map(Number).filter((v) => Number.isFinite(v) && v !== "");
    return n.length ? Math.round((n.reduce((a, b) => a + b, 0) / n.length) * 10) / 10 : null;
  };
  const POR_BLOQUE = 12;
  const buffer = await crearPdf({ layout: "landscape" }, (doc) => {
    let y = encabezado(doc, `Registro de notas · ${curso}`, `${bim} · Salón ${salon} · ${alumnos.length} alumnos`);
    if (!alumnos.length || !data.columnas.length) {
      doc.font("Helvetica").fontSize(11).fillColor(SLATE).text("No hay evaluaciones registradas para esta selección.", 40, y + 10);
      return;
    }
    const bloques = [];
    for (let i = 0; i < data.columnas.length; i += POR_BLOQUE) bloques.push([i, Math.min(i + POR_BLOQUE, data.columnas.length)]);
    bloques.forEach(([ini, fin], b) => {
      if (b > 0) { doc.addPage(); y = doc.page.margins.top; }
      const ultimo = b === bloques.length - 1;
      const anchoEval = Math.min(52, (doc.page.width - 80 - 210 - (ultimo ? 60 : 0)) / (fin - ini));
      const cols = [{ t: "Alumno", w: 210 }, ...data.columnas.slice(ini, fin).map((t) => ({ t, w: anchoEval, a: "center" }))];
      if (ultimo) cols.push({ t: "Promedio", w: 60, a: "center" });
      const filas = alumnos.map((a) => [
        a,
        ...data.notas[a].slice(ini, fin).map((v) => ({ v: v === "" ? "-" : v, color: v === "S.N." ? SLATE : colorNota(Number(v)) })),
        ...(ultimo ? [{ v: fmt(prom(data.notas[a].filter((v) => v !== "S.N."))), bold: true, color: colorNota(prom(data.notas[a].filter((v) => v !== "S.N."))) }] : []),
      ]);
      tabla(doc, 40, y, cols, filas, { alto: 20, tamano: 8 });
    });
  });
  return { pdf: buffer, nombre: `Registro_${curso.replace(/\s+/g, "_")}_${salon}_${bim.replace(/\s+/g, "")}.pdf` };
}

// ---------------- 3) ASISTENCIA DE UN DÍA ----------------
export async function pdfAsistencia(p, user, getAsistenciaDia) {
  const { alumnos } = await getAsistenciaDia(p, user);
  const nombreEstado = { P: "Presente", A: "Ausente", T: "Tardanza", "": "Pendiente" };
  const color = { P: "#15803D", A: "#B91C1C", T: "#B45309", "": SLATE };
  const total = { P: 0, A: 0, T: 0, "": 0 };
  alumnos.forEach((a) => total[a.estado]++);
  const buffer = await crearPdf({}, (doc) => {
    let y = encabezado(doc, "Registro de asistencia", `${str(p.fecha)} · ${str(p.salon) || "TODOS"}`);
    doc.font("Helvetica").fontSize(10).fillColor("#334155").text(
      `Presentes: ${total.P}    Tardanzas: ${total.T}    Ausentes: ${total.A}    Pendientes: ${total[""]}`, 40, y);
    y += 24;
    const cols = [{ t: "N°", w: 35, a: "center" }, { t: "Alumno", w: 270 }, { t: "Salón", w: 80 }, { t: "Estado", w: 130, a: "center" }];
    tabla(doc, 40, y, cols, alumnos.map((a, i) => [i + 1, a.nombre, a.salon, { v: nombreEstado[a.estado], color: color[a.estado], bold: true }]), { alto: 20 });
  });
  return { pdf: buffer, nombre: `Asistencia_${str(p.fecha).replace(/\//g, "-")}.pdf` };
}
