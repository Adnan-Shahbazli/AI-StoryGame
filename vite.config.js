import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import generateImageHandler from './api/generate-image.js';

function localImageApi() {
  return {
    name: 'local-image-api',
    configureServer(server) {
      server.middlewares.use('/api/generate-image', async (req, res, next) => {
        if (req.method !== 'POST') {
          next();
          return;
        }

        const chunks = [];
        let bodySize = 0;
        for await (const chunk of req) {
          bodySize += chunk.length;
          if (bodySize > 1024 * 1024) {
            res.statusCode = 413;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: 'Request body is too large' }));
            return;
          }
          chunks.push(chunk);
        }

        try {
          req.body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: 'Invalid JSON body' }));
          return;
        }

        const response = {
          status(statusCode) {
            res.statusCode = statusCode;
            return this;
          },
          json(payload) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify(payload));
            return this;
          },
        };

        try {
          await generateImageHandler(req, response);
        } catch (error) {
          next(error);
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [localImageApi(), react(), tailwindcss()],
});