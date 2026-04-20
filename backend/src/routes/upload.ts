import path from 'path';
import fs from 'fs';
import { Router, Request } from 'express';
import multer, { FileFilterCallback } from 'multer';
import { authenticate } from '../middleware/auth';
import { log } from '../utils/logger';

const router = Router();

const UPLOADS_DIR = path.resolve(__dirname, '..', '..', 'uploads');

// Ensure uploads directory exists
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname);
    const name = `${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`;
    cb(null, name);
  },
});

function fileFilter(_req: Request, file: Express.Multer.File, cb: FileFilterCallback) {
  if (file.mimetype.startsWith('image/') || file.mimetype.startsWith('video/')) {
    cb(null, true);
  } else {
    cb(new Error('Only image and video files are allowed'));
  }
}

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 100 * 1024 * 1024 }, // 100 MB
});

// POST /api/upload/file
router.post('/file', authenticate, (req, res) => {
  upload.single('file')(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      log.warn('[upload] Multer error', err);
      return res.status(400).json({ error: err.message });
    } else if (err instanceof Error) {
      log.warn('[upload] File filter error', err);
      return res.status(400).json({ error: err.message });
    }

    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded. Use field name "file".' });
    }

    const backendUrl = process.env.BACKEND_URL || `http://localhost:${process.env.PORT || 4000}`;
    const fileUrl = `${backendUrl}/api/upload/files/${req.file.filename}`;

    log.info('[upload] File saved', { filename: req.file.filename, size: req.file.size });

    return res.json({ fileUrl });
  });
});

// GET /api/upload/files/:filename — serve uploaded files
router.get('/files/:filename', (req, res) => {
  const filename = path.basename(req.params.filename); // prevent path traversal
  const filePath = path.join(UPLOADS_DIR, filename);

  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'File not found' });
  }

  return res.sendFile(filePath);
});

export default router;
