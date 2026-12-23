import { defineConfig } from 'vite';
import roomHandler from './api/room.js';

function localApiRoomPlugin() {
  const middleware = (req, res, next) => {
    const urlPath = (req.url || '').split('?')[0];
    if (urlPath !== '/api/room') {
      next();
      return;
    }
    Promise.resolve(roomHandler(req, res)).catch((err) => {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: false, error: 'SERVER_ERROR', message: err?.message || 'Internal error' }));
    });
  };

  return {
    name: 'local-api-room',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

export default defineConfig({
  plugins: [localApiRoomPlugin()],
});
