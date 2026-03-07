import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  base: './', // CRITICO: Hace que las rutas de los assets sean relativas para que funcione en subcarpetas de XAMPP
  server: {
    host: true, // Esto obliga a Vite a exponer la app en la red LAN automáticamente
  }
})
