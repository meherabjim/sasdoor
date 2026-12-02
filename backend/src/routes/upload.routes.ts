import { Router } from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { env } from "../config/env";
import { bad, ok } from "../lib/http";
import { sanitizeSvg } from "../lib/svgSanitize";
import { AiFileError, aiToSvg } from "../lib/aiToSvg";
import { svgToCarving } from "../lib/svgToCarving";

const dir = path.resolve(env.uploadDir);
fs.mkdirSync(dir, { recursive: true });
const allowed = new Set([".png", ".jpg", ".jpeg", ".webp", ".svg", ".gif"]);

const upload = multer({
  storage: multer.diskStorage({
    destination: dir,
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(4).toString("hex")}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, allowed.has(path.extname(file.originalname).toLowerCase())),
});

const r = Router();
r.post("/", upload.single("file"), (req, res) => {
  if (!req.file) throw bad("Upload an image (png, jpg, webp, svg) up to 5MB");

  // An SVG is a document: it can carry <script> and event handlers, and /uploads is
  // served straight off disk. Clean it before it ever sits there.
  if (path.extname(req.file.filename).toLowerCase() === ".svg") {
    const full = path.join(dir, req.file.filename);
    const clean = sanitizeSvg(fs.readFileSync(full, "utf8"));
    if (!clean) { fs.unlinkSync(full); throw bad("This SVG could not be read as a drawing"); }
    fs.writeFileSync(full, clean, "utf8");
  }

  res.status(201).json(ok({ url: `${env.publicUrl}/uploads/${req.file.filename}` }, "Uploaded"));
});

/**
 * The original a carving was made from (a photo, or the AI/PDF/SVG as it came), kept so the order
 * can show it later. Up to 60MB; an SVG is cleaned like any other.
 */
const SOURCE = new Set([".ai", ".pdf", ".svg", ".jpg", ".jpeg", ".png", ".webp"]);
const sourceUpload = multer({
  storage: multer.diskStorage({
    destination: dir,
    filename: (_req, file, cb) => cb(null, `source-${Date.now()}-${crypto.randomBytes(4).toString("hex")}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 60 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => cb(null, SOURCE.has(path.extname(file.originalname).toLowerCase())),
}).single("file");
r.post("/source", (req, res, next) => sourceUpload(req, res, (err: unknown) => {
  if (err) return next(err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE" ? bad("This file is over 60MB") : err);
  next();
}), (req, res) => {
  if (!req.file) throw bad("Upload AI, PDF, SVG, JPG, PNG or WebP");
  if (path.extname(req.file.filename) === ".svg") {
    const full = path.join(dir, req.file.filename);
    const clean = sanitizeSvg(fs.readFileSync(full, "utf8"));
    fs.writeFileSync(full, clean ?? '<svg xmlns="http://www.w3.org/2000/svg"/>', "utf8");
  }
  res.status(201).json(ok({ url: `${env.publicUrl}/uploads/${req.file.filename}` }, "Kept"));
});

/**
 * A vector design file (.ai, .pdf, .svg), read into a carving. Nothing is stored here: it stays in memory
 * and the drawing comes back for the admin to look at. Saving it is the ordinary SVG upload.
 */
const aiUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 60 * 1024 * 1024, files: 1 } }).single("file");
r.post("/drawing", (req, res, next) => aiUpload(req, res, (err: unknown) => {
  if (err) return next(err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE" ? bad("This file is over 60MB") : err);
  next();
}), async (req, res) => {
  const ext = path.extname(req.file?.originalname ?? "").toLowerCase();
  if (!req.file || ![".ai", ".pdf", ".svg"].includes(ext)) throw bad("Choose an AI, PDF or SVG file");
  try {
    res.json(ok(ext === ".svg" ? svgToCarving(req.file.buffer.toString("utf8")) : await aiToSvg(req.file.buffer), "File read"));
  } catch (e) {
    if (e instanceof AiFileError) throw bad(e.message);
    throw e;
  }
});
export default r;
