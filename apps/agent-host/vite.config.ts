import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Desktop development serves the renderer through Vite. The CommonJS
// preload ships beside the TypeScript build output.
export default defineConfig({
  plugins: [tailwindcss(), react()],
});
