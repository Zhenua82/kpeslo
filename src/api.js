const DEFAULT_API_BASE_URL = window.location.hostname === '040v8wcp-5173.euw.devtunnels.ms'
  ? 'https://040v8wcp-8000.euw.devtunnels.ms'
  : import.meta.env.PROD
    ? 'https://beseda-3xk7.onrender.com'
    : 'http://localhost:8000';
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || DEFAULT_API_BASE_URL).replace(/\/$/, '');
const AUTH_TOKEN_KEY = 'beseda_access_token';

export function getAuthToken() {
  try {
    return window.localStorage.getItem(AUTH_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token) {
  if (typeof token !== 'string' || !token.trim()) {
    throw new Error('Сервер не вернул токен авторизации.');
  }
  window.localStorage.setItem(AUTH_TOKEN_KEY, token);
}

export function clearAuthToken() {
  try {
    window.localStorage.removeItem(AUTH_TOKEN_KEY);
  } catch {
    // The application will still switch to the signed-out state.
  }
}

function notifyAuthExpired() {
  clearAuthToken();
  window.dispatchEvent(new CustomEvent('beseda:auth-expired'));
}

function buildApiUrl(path) {
  if (/^https?:\/\//i.test(path)) return path;
  return `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;
}

export function getApiUrl(path) {
  return buildApiUrl(path);
}

async function parseResponse(response) {
  const contentType = response.headers.get('content-type') || '';
  let data = null;
  if (contentType.includes('application/json')) {
    try { data = await response.json(); } catch { data = null; }
  }
  if (!response.ok) {
    const message = data?.error || data?.detail || `Ошибка сервера (${response.status}).`;
    const error = new Error(message);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

function authHeaders(headers = new Headers()) {
  const result = new Headers(headers);
  result.set('Accept', result.get('Accept') || 'application/json');
  const token = getAuthToken();
  if (token) result.set('Authorization', `Bearer ${token}`);
  else result.delete('Authorization');
  return result;
}

const MEDIA_DOWNLOAD_ATTEMPTS = 2;
const MEDIA_RETRY_DELAYS_MS = [600];
const RETRYABLE_MEDIA_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

function wait(milliseconds) {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

function isRetryableMediaError(error) {
  return !error.status || RETRYABLE_MEDIA_STATUSES.has(error.status);
}

export async function fetchAuthenticatedMedia(path, options = {}) {
  const token = getAuthToken();
  if (!token) {
    const error = new Error('Требуется повторный вход в Беседу.');
    error.status = 401;
    throw error;
  }
  const targetUrl = new URL(buildApiUrl(path), window.location.origin);
  const apiOrigin = new URL(API_BASE_URL, window.location.origin).origin;
  if (targetUrl.origin !== apiOrigin) {
    throw new Error('Защищённый файл должен загружаться с API-сервера KPESLO.');
  }

  for (let attempt = 0; attempt < MEDIA_DOWNLOAD_ATTEMPTS; attempt += 1) {
    let response;
    try {
      response = await fetch(targetUrl.toString(), {
        ...options,
        headers: authHeaders(options.headers),
        credentials: 'omit',
      });
    } catch {
      const error = new Error('Не удалось загрузить файл. Проверьте доступность сервера.');
      error.status = 0;
      if (attempt < MEDIA_DOWNLOAD_ATTEMPTS - 1) {
        await wait(MEDIA_RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw error;
    }

    if (response.status === 401) notifyAuthExpired();
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      const error = new Error(data?.error || `Не удалось загрузить файл (${response.status}).`);
      error.status = response.status;
      if (isRetryableMediaError(error) && attempt < MEDIA_DOWNLOAD_ATTEMPTS - 1) {
        await wait(MEDIA_RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw error;
    }

    try {
      return await response.blob();
    } catch {
      const error = new Error('Не удалось получить содержимое файла от сервера.');
      error.status = 0;
      if (attempt < MEDIA_DOWNLOAD_ATTEMPTS - 1) {
        await wait(MEDIA_RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw error;
    }
  }

  throw new Error('Не удалось загрузить файл после нескольких попыток.');
}

export async function updateProfile({ username, email, date_of_birth, about_me, photo, remove_photo }) {
  const formData = new FormData();
  if (username !== undefined) formData.append('username', username);
  if (email !== undefined) formData.append('email', email);
  if (date_of_birth !== undefined) formData.append('date_of_birth', date_of_birth);
  if (about_me !== undefined) formData.append('about_me', about_me);
  if (photo) formData.append('photo', photo);
  if (remove_photo) formData.append('remove_photo', '1');
  let response;
  try {
    response = await fetch(`${API_BASE_URL}/api/auth/profile/`, {
      method: 'POST',
      headers: authHeaders(),
      body: formData,
      credentials: 'omit',
    });
  } catch {
    throw new Error('Не удалось связаться с сервером. Проверьте доступность Django.');
  }
  if (response.status === 401 && getAuthToken()) notifyAuthExpired();
  return parseResponse(response);
}

export async function uploadAttachment(chatId, file, content = '') {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('content', content);
  let response;
  try {
    response = await fetch(`${API_BASE_URL}/api/chats/${chatId}/attachments/`, {
      method: 'POST',
      headers: authHeaders(),
      body: formData,
      credentials: 'omit',
    });
  } catch {
    throw new Error('Не удалось связаться с сервером. Проверьте доступность Django.');
  }
  if (response.status === 401 && getAuthToken()) notifyAuthExpired();
  return parseResponse(response);
}

export async function apiRequest(path, options = {}) {
  const { auth = true, credentials = 'omit', ...fetchOptions } = options;
  const method = (fetchOptions.method || 'GET').toUpperCase();
  const headers = new Headers(fetchOptions.headers || {});
  headers.set('Accept', headers.get('Accept') || 'application/json');
  if (fetchOptions.body !== undefined && !(fetchOptions.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  if (auth) {
    const token = getAuthToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    else headers.delete('Authorization');
  }

  let response;
  try {
    response = await fetch(buildApiUrl(path), {
      ...fetchOptions,
      method,
      headers,
      credentials,
    });
  } catch {
    throw new Error('Не удалось связаться с сервером. Проверьте доступность сервера.');
  }

  if (response.status === 401 && auth && getAuthToken()) {
    notifyAuthExpired();
  }
  return parseResponse(response);
}

async function authenticate(path, payload) {
  clearAuthToken();
  const result = await apiRequest(path, {
    method: 'POST',
    body: JSON.stringify(payload),
    auth: false,
    credentials: 'include',
  });
  setAuthToken(result?.access_token);
  return result;
}

export const authApi = {
  me: (options = {}) => apiRequest('/api/auth/me/', options),
  register: ({ username, password, email }) => authenticate('/api/auth/register/', {
    username, password, ...(email ? { email } : {}),
  }),
  login: ({ username, password }) => authenticate('/api/auth/login/', { username, password }),
  logout: async () => {
    try {
      return await apiRequest('/api/auth/logout/', {
        method: 'POST',
        body: JSON.stringify({}),
      });
    } finally {
      clearAuthToken();
    }
  },
};

export const usersApi = {
  search: (query) => apiRequest(`/api/users/search/?q=${encodeURIComponent(query)}`),
};

export const friendsApi = {
  list: () => apiRequest('/api/friends/'),
  requests: () => apiRequest('/api/friends/requests/'),
  sendRequest: (recipientId) => apiRequest('/api/friends/requests/', {
    method: 'POST', body: JSON.stringify({ recipient_id: recipientId }),
  }),
  accept: (requestId) => apiRequest(`/api/friends/requests/${requestId}/accept/`, { method: 'POST', body: JSON.stringify({}) }),
  reject: (requestId) => apiRequest(`/api/friends/requests/${requestId}/reject/`, { method: 'POST', body: JSON.stringify({}) }),
  cancel: (requestId) => apiRequest(`/api/friends/requests/${requestId}/cancel/`, { method: 'POST', body: JSON.stringify({}) }),
  remove: (userId) => apiRequest(`/api/friends/${userId}/remove/`, { method: 'DELETE' }),
};

export const chatsApi = {
  list: () => apiRequest('/api/chats/'),
  create: (participantId) => apiRequest('/api/chats/', {
    method: 'POST', body: JSON.stringify({ participant_id: participantId }),
  }),
  createGroup: ({ name, participantIds }) => apiRequest('/api/chats/', {
    method: 'POST', body: JSON.stringify({ name, participant_ids: participantIds }),
  }),
  updateGroup: (chatId, payload) => apiRequest(`/api/chats/${chatId}/manage/`, {
    method: 'PATCH', body: JSON.stringify(payload),
  }),
  leaveGroup: (chatId) => apiRequest(`/api/chats/${chatId}/manage/`, { method: 'DELETE' }),
  messages: (chatId, page = 1, pageSize = 50) => apiRequest(
    `/api/chats/${chatId}/messages/?page=${page}&page_size=${pageSize}`,
  ),
  deleteMessage: (chatId, messageId) => apiRequest(`/api/chats/${chatId}/messages/${messageId}/`, { method: 'DELETE' }),
  notificationSettings: (chatId) => apiRequest(`/api/chats/${chatId}/notification-settings/`),
  updateNotificationSettings: (chatId, muted) => apiRequest(`/api/chats/${chatId}/notification-settings/`, {
    method: 'PATCH', body: JSON.stringify({ muted }),
  }),
};

async function getWebSocketTicketUrl(path) {
  const result = await apiRequest('/api/auth/ws-ticket/', {
    method: 'POST',
    body: JSON.stringify({}),
  });
  if (!result?.ticket) {
    throw new Error('Сервер не выдал временный билет WebSocket.');
  }
  const base = API_BASE_URL.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:');
  const separator = path.includes('?') ? '&' : '?';
  return `${base}${path}${separator}ticket=${encodeURIComponent(result.ticket)}`;
}

export function getWebSocketUrl(chatId) {
  return getWebSocketTicketUrl(`/ws/chat/${encodeURIComponent(chatId)}/`);
}

export function getPresenceWebSocketUrl() {
  return getWebSocketTicketUrl('/ws/presence/');
}

export const pushApi = {
  config: () => apiRequest('/api/push/config/'),
  saveSubscription: (subscription) => apiRequest('/api/push/subscription/', {
    method: 'POST', body: JSON.stringify(subscription),
  }),
  pendingCalls: () => apiRequest('/api/calls/pending/'),
  callSignals: (callId) => apiRequest(`/api/calls/pending/${encodeURIComponent(callId)}/signals/`),
  resolvePendingCall: (callId, action) => apiRequest(`/api/calls/pending/${encodeURIComponent(callId)}/resolve/`, {
    method: 'POST', body: JSON.stringify({ action }),
  }),
  removeSubscription: (endpoint) => apiRequest('/api/push/subscription/', {
    method: 'DELETE', body: JSON.stringify({ endpoint }),
  }),
  settings: () => apiRequest('/api/notifications/settings/'),
  updateSettings: (settings) => apiRequest('/api/notifications/settings/', {
    method: 'PATCH', body: JSON.stringify(settings),
  }),
};

export const callsApi = {
  history: (page = 1, pageSize = 30) => apiRequest(`/api/calls/history/?page=${page}&page_size=${pageSize}`),
};
