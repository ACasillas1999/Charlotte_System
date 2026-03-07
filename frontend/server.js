import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;

// Servir la carpeta compilada 'dist'
app.use(express.static(path.join(__dirname, 'dist')));
// Cualquier otra ruta, la manda al index.html para que React se encargue (esto hace el '--spa')
app.get('/(.*)', (req, res) => {
  res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});
app.listen(PORT, () => {
  console.log(`✅ Frontend de NOC sirviéndose correctamente en http://localhost:${PORT}`);
});
