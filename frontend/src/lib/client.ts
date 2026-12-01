import { createApiClient } from './api';

const apiRoot = import.meta.env.VITE_API_BASE_URL ?? (import.meta.env.DEV ? 'http://localhost:5000/api' : '/api');

export const sessionRejectedEvent = 'luminex:session-rejected';

export const api = createApiClient(apiRoot, (token) =>
  window.dispatchEvent(new CustomEvent(sessionRejectedEvent, { detail: token }))
);
