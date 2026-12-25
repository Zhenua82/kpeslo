import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { authApi, chatsApi, clearAuthToken, fetchAuthenticatedMedia, friendsApi, getApiUrl, getAuthToken, getPresenceWebSocketUrl, getWebSocketUrl, pushApi, uploadAttachment, updateProfile, usersApi, callsApi } from './api';
import { WebRtcCall } from './webrtc';
import './App.css';

function friendlyError(error) {
  if (error?.status === 400) return error.message || 'Проверьте введённые данные.';
  if (error?.status === 401) return 'Сессия завершена. Войдите в аккаунт ещё раз.';
  if (error?.status === 403) return 'Запрос отклонён. Обновите страницу и попробуйте снова.';
  if (error?.status === 404) return 'Чат или пользователь больше не доступны.';
  return error?.message || 'Произошла непредвиденная ошибка.';
}

function resolveMediaPath(photoUrl) {
  if (!photoUrl) return '';
  if (photoUrl.startsWith('http://') || photoUrl.startsWith('https://')) {
    try {
      const parsed = new URL(photoUrl);
      // Normalize development URLs so all protected media is fetched from the configured API.
      if (['localhost', '127.0.0.1', '040v8wcp-8000.euw.devtunnels.ms'].includes(parsed.hostname)) {
        return `${parsed.pathname}${parsed.search}`;
      }
      return photoUrl;
    } catch {
      return photoUrl;
    }
  }
  return photoUrl;
}

const authenticatedMediaCache = new Map();

function acquireAuthenticatedObjectUrl(path) {
  let entry = authenticatedMediaCache.get(path);
  if (!entry) {
    entry = {
      refs: 0,
      url: '',
      promise: null,
    };
    entry.promise = fetchAuthenticatedMedia(path)
      .then((blob) => {
        entry.url = URL.createObjectURL(blob);
        if (entry.refs === 0) {
          URL.revokeObjectURL(entry.url);
          entry.url = '';
          if (authenticatedMediaCache.get(path) === entry) {
            authenticatedMediaCache.delete(path);
          }
          return '';
        }
        return entry.url;
      })
      .catch((error) => {
        if (authenticatedMediaCache.get(path) === entry) {
          authenticatedMediaCache.delete(path);
        }
        throw error;
      });
    authenticatedMediaCache.set(path, entry);
  }

  entry.refs += 1;
  let released = false;
  return {
    promise: entry.promise,
    release() {
      if (released) return;
      released = true;
      entry.refs = Math.max(0, entry.refs - 1);
      if (entry.refs === 0 && entry.url) {
        URL.revokeObjectURL(entry.url);
        entry.url = '';
        if (authenticatedMediaCache.get(path) === entry) {
          authenticatedMediaCache.delete(path);
        }
      }
    },
  };
}

function useAuthenticatedObjectUrl(path) {
  const [loadedMedia, setLoadedMedia] = useState({ path: '', url: '' });
  useEffect(() => {
    let active = true;
    if (!path || !getAuthToken()) return undefined;

    const media = acquireAuthenticatedObjectUrl(path);
    media.promise
      .then((url) => {
        if (active && url) setLoadedMedia({ path, url });
      })
      .catch(() => {
        // Keep the fallback avatar/file state after the bounded retry sequence.
      });

    return () => {
      active = false;
      media.release();
    };
  }, [path]);
  return loadedMedia.path === path ? loadedMedia.url : '';
}

function Avatar({ name = '?', large = false, photoUrl = null }) {
  const imageUrl = useAuthenticatedObjectUrl(resolveMediaPath(photoUrl));
  return <span className={`avatar${large ? ' avatar-large' : ''}`} aria-hidden="true">{imageUrl ? <img src={imageUrl} alt="" /> : (name.trim().charAt(0).toUpperCase() || '?')}</span>;
}

function AuthenticatedAttachment({ attachment }) {
  const image = isImageAttachment(attachment.name);
  const path = image
    ? `${attachment.download_url}${attachment.download_url.includes('?') ? '&' : '?'}preview=1`
    : attachment.download_url;
  const objectUrl = useAuthenticatedObjectUrl(path);
  if (!objectUrl) {
    return <div className={image ? 'image-attachment' : 'attachment-card'} key={attachment.id}>
      <span className="attachment-details"><strong>{attachment.name}</strong><small>Загрузка файла…</small></span>
    </div>;
  }
  if (image) {
    return <div className="image-attachment" key={attachment.id}>
      <a href={objectUrl} target="_blank" rel="noreferrer" aria-label={`Открыть изображение ${attachment.name} в полном размере`}>
        <img src={objectUrl} alt={attachment.name} loading="lazy" />
      </a>
      <a className="image-attachment-caption" href={objectUrl} download={attachment.name}>
        {attachment.name} · {formatFileSize(attachment.size)} · Скачать
      </a>
    </div>;
  }
  return <a className="attachment-card" href={objectUrl} download={attachment.name} key={attachment.id}>
    <span className="attachment-icon">↧</span>
    <span className="attachment-details"><strong>{attachment.name}</strong><small>{formatFileSize(attachment.size)} · Скачать</small></span>
  </a>;
}

function AuthScreen({ onAuthenticated }) {
  // Set to false to hide the registration tab in the frontend.
  // This is a UI switch only; disable the backend register endpoint as well for real access control.
  // const REGISTRATION_ENABLED = true;
  const REGISTRATION_ENABLED = false;
  const [mode, setMode] = useState('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    if (mode === 'register' && !REGISTRATION_ENABLED) {
      setMode('login');
      setError('Регистрация временно отключена.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const result = mode === 'register'
        ? await authApi.register({ username: username.trim(), password, email: email.trim() })
        : await authApi.login({ username: username.trim(), password });
      onAuthenticated(result.user);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  function changeMode(nextMode) {
    if (nextMode === 'register' && !REGISTRATION_ENABLED) return;
    setMode(nextMode);
    setError('');
  }

  return (
    <main className="auth-page">
      <section className="auth-card">
        <div className="brand-lockup"><img className="brand-icon" src={`${import.meta.env.BASE_URL}kpeslo-icon.png`} alt="" /><span>KPESLO</span></div>
        <h1>{mode === 'login' ? 'С возвращением' : 'Создать аккаунт'}</h1>
        <p className="auth-subtitle">{mode === 'login' ? 'Войдите, чтобы продолжить общение' : 'Присоединяйтесь к своим собеседникам'}</p>
        <div className="auth-tabs" role="tablist" aria-label="Авторизация">
          <button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'active' : ''} onClick={() => changeMode('login')}>Вход</button>
          {REGISTRATION_ENABLED && <button type="button" role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'active' : ''} onClick={() => changeMode('register')}>Регистрация</button>}
        </div>
        <form onSubmit={submit} className="auth-form">
          <label htmlFor="username">Имя пользователя</label>
          <input id="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" maxLength={150} required autoFocus />
          {mode === 'register' && <>
            <label htmlFor="email">Электронная почта <span className="optional">необязательно</span></label>
            <input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
          </>}
          <label htmlFor="password">Пароль</label>
          <input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required />
          {error && <p className="alert alert-error" role="alert">{error}</p>}
          <button className="button button-primary auth-submit" type="submit" disabled={busy}>
            {busy ? 'Подождите…' : mode === 'login' ? 'Войти' : 'Создать аккаунт'}
          </button>
        </form>
        <p className="auth-footnote">Вход защищён персональным токеном авторизации.</p>
      </section>
    </main>
  );
}

function getChatPartner(chat, currentUserId) {
  return (chat.participants || []).find((person) => person.id !== currentUserId) || chat.participants?.[0] || { username: 'Личный чат' };
}

function formatLastSeen(value) {
  if (!value) return 'Не был(а) в сети';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Не был(а) в сети';
  const now = new Date();
  const diffMs = Math.max(0, now.getTime() - date.getTime());
  if (diffMs < 60_000) return 'Был(а) в сети только что';
  if (diffMs < 3_600_000) return `Был(а) в сети ${Math.floor(diffMs / 60_000)} мин. назад`;
  if (date.toDateString() === now.toDateString()) return `Был(а) в сети в ${new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(date)}`;
  return `Был(а) в сети ${new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(date)}`;
}

function formatTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(date);
  }
  return new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit' }).format(date);
}

function formatCallDuration(value) {
  const total = Math.max(0, Number(value) || 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours) return `${hours} ч ${minutes} мин`;
  if (minutes) return `${minutes} мин ${seconds} с`;
  return `${seconds} с`;
}

function formatCallDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
}

function isImageAttachment(name = '') {
  return /\.(png|jpe?g|gif|webp)$/i.test(name);
}

function formatFileSize(size) {
  if (!Number.isFinite(size) || size < 0) return 'Файл';
  if (size < 1024) return `${size} Б`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} КБ`;
  return `${(size / (1024 * 1024)).toFixed(1)} МБ`;
}

function mergeMessages(existing, incoming) {
  const byId = new Map();
  [...existing, ...incoming].forEach((message) => {
    if (message && message.id != null) byId.set(message.id, message);
  });
  return [...byId.values()].sort((a, b) => {
    const dateDiff = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
    return dateDiff || a.id - b.id;
  });
}

function Messenger({ user, onLogout, onSessionExpired, onUserUpdated }) {
  const [chats, setChats] = useState([]);
  const [selectedChat, setSelectedChat] = useState(null);
  const [messages, setMessages] = useState([]);
  const [messageText, setMessageText] = useState('');
  const [selectedFile, setSelectedFile] = useState(null);
  const selectedFilePreview = useMemo(() => selectedFile && isImageAttachment(selectedFile.name) ? URL.createObjectURL(selectedFile) : '', [selectedFile]);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [friends, setFriends] = useState([]);
  const [incomingRequests, setIncomingRequests] = useState([]);
  const [outgoingRequests, setOutgoingRequests] = useState([]);
  const [friendActionBusy, setFriendActionBusy] = useState(null);
  const [showProfile, setShowProfile] = useState(false);
  const [showCallHistory, setShowCallHistory] = useState(false);
  const [callHistory, setCallHistory] = useState([]);
  const [callHistoryPage, setCallHistoryPage] = useState(1);
  const [callHistoryHasMore, setCallHistoryHasMore] = useState(false);
  const [callHistoryLoading, setCallHistoryLoading] = useState(false);
  const [callHistoryError, setCallHistoryError] = useState('');
  const [profileUsername, setProfileUsername] = useState(user.username || '');
  const [profileEmail, setProfileEmail] = useState(user.email || '');
  const [profileBirthDate, setProfileBirthDate] = useState(user.date_of_birth || '');
  const [profileAbout, setProfileAbout] = useState(user.about_me || '');
  const [profilePhoto, setProfilePhoto] = useState(null);
  const profilePhotoPreview = useMemo(() => profilePhoto ? URL.createObjectURL(profilePhoto) : '', [profilePhoto]);
  useEffect(() => () => { if (profilePhotoPreview) URL.revokeObjectURL(profilePhotoPreview); }, [profilePhotoPreview]);
  const [removeProfilePhoto, setRemoveProfilePhoto] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [profileBusy, setProfileBusy] = useState(false);
  const [pushState, setPushState] = useState('unknown');
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState('');
  const [notificationSettings, setNotificationSettings] = useState({
    messages_enabled: true, calls_enabled: true, sound_enabled: true,
  });
  const [notificationSettingsBusy, setNotificationSettingsBusy] = useState('');
  const [notificationSettingsLoaded, setNotificationSettingsLoaded] = useState(false);
  const [notificationSettingsError, setNotificationSettingsError] = useState('');
  const [chatMuted, setChatMuted] = useState(false);
  const [chatMuteLoadedForId, setChatMuteLoadedForId] = useState(null);
  const chatMuteLoaded = Boolean(selectedChat?.id && chatMuteLoadedForId === selectedChat.id);
  const [chatMuteBusy, setChatMuteBusy] = useState(false);
  const soundEnabledRef = useRef(false);
  const chatMutedRef = useRef(false);
  const chatMuteLoadedRef = useRef(false);
  const messageAudioContextRef = useRef(null);
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [selectedGroupMembers, setSelectedGroupMembers] = useState([]);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [showGroupManage, setShowGroupManage] = useState(false);
  const [showGroupInfo, setShowGroupInfo] = useState(false);
  const [groupManageName, setGroupManageName] = useState('');
  const [selectedGroupAdditions, setSelectedGroupAdditions] = useState([]);
  const [groupActionBusy, setGroupActionBusy] = useState(false);
  const [loadingChats, setLoadingChats] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [historyPage, setHistoryPage] = useState(1);
  const [hasOlder, setHasOlder] = useState(false);
  const [error, setError] = useState('');
  const [socketState, setSocketState] = useState('connecting');
  const [partnerTyping, setPartnerTyping] = useState(false);
  const [presenceByUserId, setPresenceByUserId] = useState({});
  const onlineUserIdsRef = useRef(new Set());
  const [mobileChatOpen, setMobileChatOpen] = useState(false);
  const [activeCall, setActiveCall] = useState(null);
  const [presenceSocketState, setPresenceSocketState] = useState('connecting');
  const pendingCallActionRef = useRef(null);
  const seenCallSignalIdsRef = useRef(new Set());
  const [localCallStream, setLocalCallStream] = useState(null);
  const [remoteCallStream, setRemoteCallStream] = useState(null);
  const callRef = useRef(null);
  const activeCallRef = useRef(null);
  const localCallMediaRef = useRef(null);
  const remoteCallMediaRef = useRef(null);
  const callPartner = selectedChat ? getChatPartner(selectedChat, user.id) : null;
  const socketRef = useRef(null);
  const presenceSocketRef = useRef(null);
  const chatsRef = useRef(chats);
  const friendsRef = useRef(friends);
  const ringtoneAudioContextRef = useRef(null);
  const ringtoneTimerRef = useRef(null);
  const ringtoneNodesRef = useRef([]);
  const pushSyncPromiseRef = useRef(null);
  const activeChatIdRef = useRef(null);
  useEffect(() => {
    activeChatIdRef.current = selectedChat?.id ?? null;
  }, [selectedChat?.id]);
  useEffect(() => {
    soundEnabledRef.current = notificationSettingsLoaded && notificationSettings.sound_enabled;
  }, [notificationSettings.sound_enabled, notificationSettingsLoaded]);
  useEffect(() => {
    chatMutedRef.current = chatMuted;
  }, [chatMuted]);
  const requestedChatIdRef = useRef(
    Number(new URLSearchParams(window.location.search).get('chat_id')) || null
  );

  const loadCallHistory = useCallback(async (page = 1, append = false) => {
    setCallHistoryLoading(true);
    setCallHistoryError('');
    try {
      const data = await callsApi.history(page, 30);
      setCallHistory((current) => append ? [...current, ...(data.calls || [])] : (data.calls || []));
      setCallHistoryPage(data.page || page);
      setCallHistoryHasMore(Boolean(data.has_more));
    } catch (err) {
      if (err.status === 401) onSessionExpired();
      else setCallHistoryError(friendlyError(err));
    } finally {
      setCallHistoryLoading(false);
    }
  }, [onSessionExpired]);

  useEffect(() => {
    if (!selectedFilePreview) return undefined;
    return () => URL.revokeObjectURL(selectedFilePreview);
  }, [selectedFilePreview]);

  useEffect(() => {
    chatsRef.current = chats;
    friendsRef.current = friends;
  }, [chats, friends]);
  useEffect(() => { activeCallRef.current = activeCall; }, [activeCall]);

  const updateNotificationSetting = useCallback(async (field, value) => {
    setNotificationSettingsBusy(field);
    setNotificationSettingsError('');
    try {
      const data = await pushApi.updateSettings({ [field]: value });
      setNotificationSettings(data.settings);
      setNotificationSettingsLoaded(true);
    } catch (err) {
      if (err.status === 401) onSessionExpired();
      else setNotificationSettingsError(friendlyError(err));
    } finally {
      setNotificationSettingsBusy('');
    }
  }, [onSessionExpired]);

  useEffect(() => {
    let cancelled = false;
    pushApi.settings().then((data) => {
      if (!cancelled) {
        setNotificationSettings(data.settings);
        setNotificationSettingsLoaded(true);
      }
    }).catch((err) => {
      if (!cancelled && err.status !== 401) setNotificationSettingsError(friendlyError(err));
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    chatMutedRef.current = false;
    chatMuteLoadedRef.current = false;
    if (!selectedChat?.id) return () => { cancelled = true; };
    chatsApi.notificationSettings(selectedChat.id).then((data) => {
      if (!cancelled) {
        setChatMuted(Boolean(data.muted));
        chatMutedRef.current = Boolean(data.muted);
        chatMuteLoadedRef.current = true;
        setChatMuteLoadedForId(selectedChat.id);
      }
    }).catch((err) => {
      if (!cancelled) {
        if (err.status === 401) onSessionExpired();
        else setError(friendlyError(err));
      }
    });
    return () => { cancelled = true; };
  }, [selectedChat?.id, onSessionExpired]);

  async function toggleChatMute() {
    if (!selectedChat?.id || !chatMuteLoaded || chatMuteBusy) return;
    setChatMuteBusy(true);
    try {
      const data = await chatsApi.updateNotificationSettings(selectedChat.id, !chatMuted);
      setChatMuted(Boolean(data.muted));
      chatMutedRef.current = Boolean(data.muted);
      chatMuteLoadedRef.current = true;
      setChatMuteLoadedForId(selectedChat.id);
    } catch (err) {
      if (err.status === 401) onSessionExpired();
      else setError(friendlyError(err));
    } finally {
      setChatMuteBusy(false);
    }
  }

  const playIncomingMessageSound = useCallback(() => {
    if (!soundEnabledRef.current || !chatMuteLoadedRef.current || chatMutedRef.current) return;
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;
      const context = messageAudioContextRef.current || new AudioContextClass();
      messageAudioContextRef.current = context;
      if (context.state === 'suspended') void context.resume().catch(() => {});
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = 740;
      gain.gain.setValueAtTime(0.0001, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.055, context.currentTime + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.16);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.17);
    } catch { /* Browser autoplay/audio restrictions are non-fatal. */ }
  }, []);

  const syncPushSubscription = useCallback(async ({ requestPermission = false } = {}) => {
    if (pushSyncPromiseRef.current) return pushSyncPromiseRef.current;

    const run = (async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        setPushState("unsupported");
        return false;
      }

      setPushError("");
      const config = await pushApi.config();
      if (!config?.enabled || !config.vapid_public_key) {
        setPushState("unavailable");
        return false;
      }

      let permission = Notification.permission;
      if (permission === "default" && requestPermission) {
        permission = await Notification.requestPermission();
      }
      if (permission !== "granted") {
        setPushState(permission === "denied" ? "denied" : "disabled");
        return false;
      }

      const registration = await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL, updateViaCache: "none" });
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        const padding = "=".repeat((4 - (config.vapid_public_key.length % 4)) % 4);
        const base64 = (config.vapid_public_key + padding).replace(/-/g, "+").replace(/_/g, "/");
        const raw = window.atob(base64);
        const applicationServerKey = Uint8Array.from(raw, (char) => char.charCodeAt(0));
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey,
        });
      }

      const saved = await pushApi.saveSubscription(subscription.toJSON());
      const syncToken = saved?.subscription?.sync_token;
      const serviceWorker = registration.active || navigator.serviceWorker.controller;
      if (syncToken && serviceWorker) {
        serviceWorker.postMessage({
          type: "configure_push_sync",
          apiUrl: getApiUrl(""),
          vapidPublicKey: config.vapid_public_key,
          syncToken,
          endpoint: subscription.endpoint,
        });
      }
      setPushState("enabled");
      return true;
    })();

    pushSyncPromiseRef.current = run;
    try {
      return await run;
    } finally {
      if (pushSyncPromiseRef.current === run) pushSyncPromiseRef.current = null;
    }
  }, []);

  const enablePushNotifications = useCallback(async () => {
    setPushBusy(true);
    try {
      await syncPushSubscription({ requestPermission: true });
    } catch (err) {
      setPushError(friendlyError(err));
    } finally {
      setPushBusy(false);
    }
  }, [syncPushSubscription]);

  const disablePushNotifications = useCallback(async () => {
    setPushBusy(true);
    setPushError('');
    try {
      const registration = await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL);
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        await pushApi.removeSubscription(subscription.endpoint);
        await subscription.unsubscribe();
      }
      const serviceWorker = await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL);
      serviceWorker?.active?.postMessage({ type: 'clear_push_sync' });
      setPushState('disabled');
    } catch (err) {
      setPushError(friendlyError(err));
    } finally {
      setPushBusy(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const syncExistingPermission = async () => {
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
        if (!cancelled) setPushState('unsupported');
        return;
      }
      if (Notification.permission === 'denied') {
        if (!cancelled) setPushState('denied');
        return;
      }
      if (Notification.permission !== 'granted') {
        if (!cancelled) setPushState('disabled');
        return;
      }
      try {
        await syncPushSubscription();
      } catch (err) {
        if (!cancelled) {
          setPushState('unavailable');
          setPushError(friendlyError(err));
        }
      }
    };
    void syncExistingPermission();
    return () => { cancelled = true; };
  }, [syncPushSubscription]);

  useEffect(() => {
    const handleServiceWorkerMessage = (event) => {
      const message = event.data;
      if (message?.type !== 'incoming_call_action' || !message.call_id) return;

      if (message.action === 'accept' || message.action === 'reject') {
        pendingCallActionRef.current = {
          callId: message.call_id,
          action: message.action,
        };
      }

      void pushApi.pendingCalls().then((data) => {
        if (activeCallRef.current) return;
        const pending = data?.calls || [];
        const call = pending.find((item) => item.call_id === message.call_id);
        if (!call) return;
        setActiveCall({
          callId: call.call_id,
          chatId: call.chat_id,
          kind: call.call_kind,
          peerId: call.sender_id,
          peerName: call.sender_username,
          incoming: true,
          status: 'incoming',
        });
      }).catch((err) => {
        if (err.status === 401) onSessionExpired();
      });
    };

    navigator.serviceWorker?.addEventListener('message', handleServiceWorkerMessage);
    return () => {
      navigator.serviceWorker?.removeEventListener('message', handleServiceWorkerMessage);
    };
  }, [onSessionExpired]);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const requestedCallId = params.get('incoming_call');
    const requestedAction = params.get('call_action');
    if (requestedCallId && (requestedAction === 'accept' || requestedAction === 'reject')) {
      pendingCallActionRef.current = { callId: requestedCallId, action: requestedAction };
    }
    const loadPendingCalls = async () => {
      try {
        const data = await pushApi.pendingCalls();
        if (cancelled || activeCallRef.current) return;
        const pending = data?.calls || [];
        const requested = requestedCallId ? pending.find((call) => call.call_id === requestedCallId) : null;
        const call = requested || pending[0];
        if (call) {
          setActiveCall({ callId: call.call_id, chatId: call.chat_id, kind: call.call_kind, peerId: call.sender_id, peerName: call.sender_username, incoming: true, status: 'incoming' });
        }
      } catch (err) {
        if (!cancelled && err.status === 401) onSessionExpired();
      }
    };
    void loadPendingCalls();
    return () => { cancelled = true; };
  }, [onSessionExpired]);

  const stopIncomingRingtone = useCallback(() => {
    if (ringtoneTimerRef.current) {
      window.clearTimeout(ringtoneTimerRef.current);
      ringtoneTimerRef.current = null;
    }
    ringtoneNodesRef.current.forEach((node) => {
      try { node.stop(); } catch { /* The tone may already have finished. */ }
      try { node.disconnect(); } catch { /* The node may already be disconnected. */ }
    });
    ringtoneNodesRef.current = [];
  }, []);

  const playIncomingRingtone = useCallback(async () => {
    if (!activeCallRef.current?.incoming) return;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;

    try {
      const audioContext = ringtoneAudioContextRef.current || new AudioContextClass();
      ringtoneAudioContextRef.current = audioContext;
      if (audioContext.state === 'suspended') await audioContext.resume();
      if (audioContext.state !== 'running' || !activeCallRef.current?.incoming || ringtoneTimerRef.current) return;

      const ringBurst = () => {
        if (!activeCallRef.current?.incoming || audioContext.state !== 'running') return;
        const now = audioContext.currentTime;
        const nodes = [];
        [440, 480].forEach((frequency) => {
          const oscillator = audioContext.createOscillator();
          const gain = audioContext.createGain();
          oscillator.type = 'sine';
          oscillator.frequency.setValueAtTime(frequency, now);
          gain.gain.setValueAtTime(0.0001, now);
          gain.gain.linearRampToValueAtTime(0.12, now + 0.035);
          gain.gain.setValueAtTime(0.12, now + 0.32);
          gain.gain.linearRampToValueAtTime(0.0001, now + 0.48);
          oscillator.connect(gain);
          gain.connect(audioContext.destination);
          oscillator.start(now);
          oscillator.stop(now + 0.5);
          nodes.push(oscillator, gain);
        });
        ringtoneNodesRef.current = nodes;
        ringtoneTimerRef.current = window.setTimeout(() => {
          nodes.forEach((node) => { try { node.disconnect(); } catch { /* Already disconnected. */ } });
          ringtoneNodesRef.current = [];
          ringtoneTimerRef.current = null;
          if (activeCallRef.current?.incoming) ringBurst();
        }, 1550);
      };
      ringBurst();
    } catch {
      // Browsers may block background audio until the user has interacted with the page.
    }
  }, []);

  useEffect(() => {
    const unlockAudio = () => {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;
      const audioContext = ringtoneAudioContextRef.current || new AudioContextClass();
      ringtoneAudioContextRef.current = audioContext;
      if (audioContext.state === 'suspended') {
        void audioContext.resume().then(() => {
          if (activeCallRef.current?.incoming) void playIncomingRingtone();
        }).catch(() => {});
      } else if (activeCallRef.current?.incoming) {
        void playIncomingRingtone();
      }
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('touchstart', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
    };
    window.addEventListener('pointerdown', unlockAudio, { passive: true });
    window.addEventListener('touchstart', unlockAudio, { passive: true });
    window.addEventListener('keydown', unlockAudio);
    return () => {
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('touchstart', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
    };
  }, [playIncomingRingtone]);

  useEffect(() => {
    if (activeCall?.incoming) void playIncomingRingtone();
    else stopIncomingRingtone();
    return () => stopIncomingRingtone();
  }, [activeCall?.incoming, playIncomingRingtone, stopIncomingRingtone]);

  useEffect(() => () => {
    stopIncomingRingtone();
    if (ringtoneAudioContextRef.current) void ringtoneAudioContextRef.current.close().catch(() => {});
  }, [stopIncomingRingtone]);

  const reconnectRef = useRef(null);
  const typingTimeoutRef = useRef(null);
  const partnerTypingTimeoutRef = useRef(null);
  const typingActiveRef = useRef(false);
  const messagesEndRef = useRef(null);
  const messageInputRef = useRef(null);
  const fileInputRef = useRef(null);
  const shouldScrollRef = useRef(true);

  const closeActiveCall = useCallback((notify = true) => {
    const call = callRef.current;
    const callChatId = activeCallRef.current?.chatId || call?.chatId;
    if (notify && call?.callId && call?.targetUserId && callChatId) {
      if (presenceSocketRef.current?.readyState === WebSocket.OPEN) {
        try {
          presenceSocketRef.current.send(JSON.stringify({
            type: 'call_end',
            chat_id: callChatId,
            call_id: call.callId,
            target_user_id: call.targetUserId,
          }));
        } catch { /* REST fallback below remains authoritative. */ }
      }
      void pushApi.resolvePendingCall(call.callId, 'end').catch(() => {});
    }
    callRef.current = null;
    call?.close();
    setActiveCall(null);
    setLocalCallStream(null);
    setRemoteCallStream(null);
  }, []);

  const sendCallSignal = useCallback((payload) => {
    if (presenceSocketRef.current?.readyState !== WebSocket.OPEN) throw new Error('Соединение для звонков недоступно.');
    const chatId = payload.chat_id || activeCallRef.current?.chatId || callRef.current?.chatId;
    if (!chatId) throw new Error('Не удалось определить чат звонка.');
    presenceSocketRef.current.send(JSON.stringify({ ...payload, chat_id: chatId }));
  }, []);

  const startCall = useCallback(async (kind) => {
    if (!selectedChat || selectedChat.name || !callPartner?.id || activeCall) return;
    const callId = crypto.randomUUID();
    const targetUserId = callPartner.id;
    const call = new WebRtcCall({
      kind,
      initiator: true,
      sendSignal: sendCallSignal,
      onRemoteStream: setRemoteCallStream,
      onState: (state) => {
        if (state === 'failed') {
          closeActiveCall(true);
        } else if (state === 'closed' && callRef.current === call) {
          closeActiveCall(false);
        } else if (state === 'disconnected') {
          // ICE disconnection can be transient; give the connection time to recover.
          window.setTimeout(() => {
            if (callRef.current === call && call.peer?.connectionState === 'disconnected') {
              closeActiveCall(true);
            }
          }, 10000);
        }
      },
    });
    call.chatId = selectedChat.id;
    callRef.current = call;
    setActiveCall({ callId, chatId: selectedChat.id, kind, peerId: targetUserId, peerName: callPartner.username, incoming: false, status: 'calling' });
    try {
      await call.prepare(callId, targetUserId);
      setLocalCallStream(call.getLocalStream());
      sendCallSignal({ type: 'call_invite', chat_id: selectedChat.id, call_id: callId, target_user_id: targetUserId, call_kind: kind });
    } catch (error) {
      sendCallSignal({ type: 'call_end', chat_id: selectedChat.id, call_id: callId, target_user_id: targetUserId });
      call.close();
      callRef.current = null;
      setActiveCall(null);
      setError(error?.name === 'NotAllowedError' ? 'Доступ к камере или микрофону запрещён браузером.' : error?.message || 'Не удалось начать звонок.');
    }
  }, [activeCall, callPartner, closeActiveCall, selectedChat, sendCallSignal]);

  const handleDurableCallSignal = useCallback(async (payload) => {
    if (!payload?.signal_id || !payload.call_id) return false;
    const call = callRef.current;
    // Do not mark a signal as seen until its matching PeerConnection exists.
    // Otherwise an early recovery response can permanently discard the offer.
    if (!call || call.callId !== payload.call_id) return false;
    if (seenCallSignalIdsRef.current.has(payload.signal_id)) return false;
    seenCallSignalIdsRef.current.add(payload.signal_id);
    try {
      if (payload.type === 'webrtc_offer') {
        await call.handleOffer(payload.sdp);
        return true;
      }
      if (payload.type === 'webrtc_answer') {
        await call.handleAnswer(payload.sdp);
        return true;
      }
      if (payload.type === 'webrtc_ice_candidate') {
        await call.handleIceCandidate(payload.candidate);
        return true;
      }
      return false;
    } catch (error) {
      seenCallSignalIdsRef.current.delete(payload.signal_id);
      throw error;
    }
  }, []);

  const recoverCallSignals = useCallback(async (callId, maxWaitMs = 15000) => {
    const startedAt = Date.now();
    let delay = 350;
    while (Date.now() - startedAt < maxWaitMs) {
      if (callRef.current?.callId !== callId) return;
      try {
        const data = await pushApi.callSignals(callId);
        const signals = data?.signals || [];
        for (const signal of signals) {
          try {
            await handleDurableCallSignal(signal);
          } catch (error) {
            setError(error?.message || 'Не удалось восстановить сигнализацию звонка.');
          }
        }
        const state = callRef.current?.peer?.connectionState;
        if (state === 'connected' || state === 'completed') return;
      } catch (error) {
        if (error.status === 401) {
          onSessionExpired();
          return;
        }
      }
      await new Promise((resolve) => window.setTimeout(resolve, delay));
      delay = Math.min(delay + 150, 1000);
    }
  }, [handleDurableCallSignal, onSessionExpired]);

  const acceptCall = useCallback(async () => {
    const incoming = activeCall;
    if (!incoming) return;
    const call = new WebRtcCall({
      kind: incoming.kind,
      initiator: false,
      sendSignal: sendCallSignal,
      onRemoteStream: setRemoteCallStream,
      onState: (state) => {
        if (state === 'failed') {
          closeActiveCall(true);
        } else if (state === 'closed' && callRef.current === call) {
          closeActiveCall(false);
        } else if (state === 'disconnected') {
          // ICE disconnection can be transient; give the connection time to recover.
          window.setTimeout(() => {
            if (callRef.current === call && call.peer?.connectionState === 'disconnected') {
              closeActiveCall(true);
            }
          }, 10000);
        }
      },
    });
    call.chatId = incoming.chatId;
    callRef.current = call;
    setActiveCall((current) => current ? { ...current, incoming: false, status: 'connecting' } : current);
    try {
      // Complete ICE configuration, PeerConnection creation and getUserMedia
      // before telling the caller to create an offer. This avoids racing the
      // incoming offer against a second ensurePeer()/ensureLocalStream() call.
      await call.accept(incoming.callId, incoming.peerId);
      setLocalCallStream(call.getLocalStream());
      sendCallSignal({ type: 'call_accept', chat_id: incoming.chatId, call_id: incoming.callId, target_user_id: incoming.peerId });
      await pushApi.resolvePendingCall(incoming.callId, 'accept').catch(() => {});
      void recoverCallSignals(incoming.callId);
    } catch (error) {
      sendCallSignal({ type: 'call_reject', chat_id: incoming.chatId, call_id: incoming.callId, target_user_id: incoming.peerId });
      closeActiveCall(false);
      setError(error?.name === 'NotAllowedError' ? 'Доступ к камере или микрофону запрещён браузером.' : error?.message || 'Не удалось принять звонок.');
    }
  }, [activeCall, closeActiveCall, recoverCallSignals, sendCallSignal]);

  const rejectCall = useCallback(() => {
    const incoming = activeCall;
    if (!incoming) return;
    try { sendCallSignal({ type: 'call_reject', chat_id: incoming.chatId, call_id: incoming.callId, target_user_id: incoming.peerId }); } catch { /* socket may already be closed */ }
    void pushApi.resolvePendingCall(incoming.callId, 'reject').catch(() => {});
    closeActiveCall(false);
  }, [activeCall, closeActiveCall, sendCallSignal]);

  useEffect(() => {
    const requested = pendingCallActionRef.current;
    if (!requested || !activeCall || activeCall.callId !== requested.callId || !presenceSocketRef.current || presenceSocketRef.current.readyState !== WebSocket.OPEN) return;
    pendingCallActionRef.current = null;
    window.history.replaceState({}, document.title, window.location.pathname);
    if (requested.action === 'accept') void acceptCall();
    else rejectCall();
  }, [acceptCall, rejectCall, activeCall, presenceSocketState]);

  useEffect(() => {
    if (localCallMediaRef.current) localCallMediaRef.current.srcObject = localCallStream || null;
    if (remoteCallMediaRef.current) remoteCallMediaRef.current.srcObject = remoteCallStream || null;
  }, [localCallStream, remoteCallStream]);

  const loadChats = useCallback(async (preferredChatId = null) => {
    setLoadingChats(true);
    try {
      const data = await chatsApi.list();
      const list = Array.isArray(data) ? data : (data.chats || data.results || []);
      setChats(list);
      setSelectedChat((current) => {
        const targetId = preferredChatId ?? current?.id;
        return list.find((chat) => chat.id === targetId) || current && list.find((chat) => chat.id === current.id) || list[0] || null;
      });
      setError('');
    } catch (err) {
      if (err.status === 401) onSessionExpired();
      else setError(friendlyError(err));
    } finally {
      setLoadingChats(false);
    }
  }, [onSessionExpired]);

  useEffect(() => {
    let active = true;
    void (async () => {
      await Promise.resolve();
      if (active) await loadChats(requestedChatIdRef.current);
    })();
    return () => { active = false; };
  }, [loadChats]);

  useEffect(() => {
    if (!requestedChatIdRef.current || selectedChat?.id !== requestedChatIdRef.current) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('chat_id');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    requestedChatIdRef.current = null;
  }, [selectedChat?.id]);

  const loadFriendData = useCallback(async () => {
    try {
      const [friendData, requestData] = await Promise.all([friendsApi.list(), friendsApi.requests()]);
      setFriends(friendData.friends || []);
      setIncomingRequests(requestData.incoming || []);
      setOutgoingRequests(requestData.outgoing || []);
    } catch (err) {
      if (err.status === 401) onSessionExpired();
      else setError(friendlyError(err));
    }
  }, [onSessionExpired]);

  useEffect(() => {
    let active = true;
    void (async () => {
      await Promise.resolve();
      if (active) await loadFriendData();
    })();
    return () => { active = false; };
  }, [loadFriendData]);

  async function removeFriend(person) {
    if (!window.confirm(`Удалить пользователя «${person.username}» из друзей?`)) return;
    await runFriendAction(`remove-${person.id}`, () => friendsApi.remove(person.id));
  }

  async function deleteMessage(message) {
    if (!selectedChat || message.sender_id !== user.id) return;
    if (!window.confirm('Удалить это сообщение? Вложенные файлы тоже будут удалены.')) return;
    try {
      await chatsApi.deleteMessage(selectedChat.id, message.id);
      setMessages((current) => current.filter((item) => item.id !== message.id));
      await loadChats(selectedChat.id);
    } catch (err) {
      if (err.status === 401) onSessionExpired();
      else setError(friendlyError(err));
    }
  }

  async function runFriendAction(key, action) {
    setFriendActionBusy(key);
    setError('');
    try {
      await action();
      await loadFriendData();
      if (searchText.trim()) {
        const data = await usersApi.search(searchText.trim());
        setSearchResults(data.users || []);
      }
    } catch (err) {
      if (err.status === 401) onSessionExpired();
      else setError(friendlyError(err));
    } finally { setFriendActionBusy(null); }
  }

  useEffect(() => {
    const syncActiveChat = () => {
      const socket = presenceSocketRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      const chatId = document.visibilityState === 'visible' ? (selectedChat?.id ?? null) : null;
      try {
        socket.send(JSON.stringify({ type: 'active_chat', chat_id: chatId }));
      } catch { /* The reconnect handler sends the latest state. */ }
    };

    syncActiveChat();
    document.addEventListener('visibilitychange', syncActiveChat);
    return () => document.removeEventListener('visibilitychange', syncActiveChat);
  }, [selectedChat?.id, presenceSocketState]);

  useEffect(() => {
    let cancelled = false;
    let socket;
    let retryDelay = 1500;
    let retryTimer;
    const connect = async () => {
      if (cancelled) return;
      let socketUrl;
      try {
        socketUrl = await getPresenceWebSocketUrl();
      } catch (error) {
        if (cancelled) return;
        if (error?.status === 401) {
          setPresenceSocketState('disconnected');
          return;
        }
        setPresenceSocketState('connecting');
        retryTimer = window.setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 10000);
        return;
      }
      if (cancelled) return;
      const nextSocket = new WebSocket(socketUrl);
      socket = nextSocket;
      presenceSocketRef.current = nextSocket;
      nextSocket.onmessage = (event) => {
        let payload;
        try { payload = JSON.parse(event.data); } catch { return; }
        if (payload.type === 'call_invite') {
          if (payload.sender_id === user.id || activeCallRef.current) return;
          setActiveCall({ callId: payload.call_id, chatId: payload.chat_id, kind: payload.call_kind, peerId: payload.sender_id, peerName: payload.sender_username, incoming: true, status: 'incoming' });
        } else if (payload.type === 'call_accept') {
          if (payload.sender_id !== activeCallRef.current?.peerId || payload.call_id !== activeCallRef.current?.callId || !callRef.current) return;
          setActiveCall((current) => current ? { ...current, status: 'connecting' } : current);
          void callRef.current.createOffer().catch((error) => setError(error?.message || 'Не удалось подключить звонок.'));
        } else if (payload.type === 'call_reject') {
          if (payload.call_id === activeCallRef.current?.callId) {
            closeActiveCall(false);
            setError('Собеседник отклонил звонок.');
          }
        } else if (payload.type === 'call_end') {
          if (payload.call_id === activeCallRef.current?.callId) closeActiveCall(false);
        } else if (payload.type === 'webrtc_offer' || payload.type === 'webrtc_answer' || payload.type === 'webrtc_ice_candidate') {
          if (payload.call_id !== activeCallRef.current?.callId || !callRef.current) return;
          void (payload.signal_id ? handleDurableCallSignal(payload) : (async () => {
            if (payload.type === 'webrtc_offer') await callRef.current.handleOffer(payload.sdp);
            else if (payload.type === 'webrtc_answer') await callRef.current.handleAnswer(payload.sdp);
            else await callRef.current.handleIceCandidate(payload.candidate);
          })()).catch((error) => setError(error?.message || 'Не удалось восстановить соединение звонка.'));
        } else if (payload.type === 'presence_snapshot') {
          const onlineIds = new Set(payload.online_user_ids || []);
          onlineUserIdsRef.current = onlineIds;
          setPresenceByUserId((current) => {
            const next = { ...current };
            chatsRef.current.forEach((chat) => (chat.participants || []).forEach((person) => {
              if (person.id !== user.id) next[person.id] = {
                is_online: onlineIds.has(person.id),
                last_seen_at: person.last_seen || next[person.id]?.last_seen_at || null,
              };
            }));
            friendsRef.current.forEach((person) => {
              next[person.id] = { is_online: onlineIds.has(person.id), last_seen_at: person.last_seen || next[person.id]?.last_seen_at || null };
            });
            return next;
          });
        } else if (payload.type === 'presence_changed' && payload.user_id !== user.id) {
          if (payload.is_online) onlineUserIdsRef.current.add(payload.user_id);
          else onlineUserIdsRef.current.delete(payload.user_id);
          setPresenceByUserId((current) => ({
            ...current,
            [payload.user_id]: {
              is_online: Boolean(payload.is_online),
              last_seen_at: payload.last_seen_at || current[payload.user_id]?.last_seen_at || null,
            },
          }));
        }
      };
      nextSocket.onopen = () => {
        if (presenceSocketRef.current !== nextSocket) return;
        retryDelay = 1500;
        setPresenceSocketState('connected');
        try {
          const chatId = document.visibilityState === 'visible' ? activeChatIdRef.current : null;
          nextSocket.send(JSON.stringify({ type: 'active_chat', chat_id: chatId }));
        } catch { /* Presence reconnect will retry the active-chat state. */ }
        const currentCall = activeCallRef.current;
        if (currentCall?.callId && callRef.current) void recoverCallSignals(currentCall.callId, 8000);
      };
      nextSocket.onclose = () => {
        if (presenceSocketRef.current === nextSocket) presenceSocketRef.current = null;
        setPresenceSocketState('connecting');
        if (cancelled) return;
        retryTimer = window.setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 10000);
      };
      nextSocket.onerror = () => {
        if (nextSocket.readyState !== WebSocket.CLOSED) nextSocket.close();
      };
    };
    retryTimer = window.setTimeout(connect, 300);
    return () => {
      cancelled = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      if (socket) { socket.onclose = null; socket.close(); }
      if (presenceSocketRef.current === socket) presenceSocketRef.current = null;
      setPresenceSocketState('connecting');
    };
  }, [closeActiveCall, handleDurableCallSignal, recoverCallSignals, user.id]);

  useEffect(() => {
    if (!onlineUserIdsRef.current.size && chats.length === 0) return;
    setPresenceByUserId((current) => {
      const next = { ...current };
      chats.forEach((chat) => (chat.participants || []).forEach((person) => {
        if (person.id !== user.id) next[person.id] = {
          is_online: onlineUserIdsRef.current.has(person.id),
          last_seen_at: person.last_seen || next[person.id]?.last_seen_at || null,
        };
      }));
      friends.forEach((person) => {
        next[person.id] = { is_online: onlineUserIdsRef.current.has(person.id), last_seen_at: person.last_seen || next[person.id]?.last_seen_at || null };
      });
      return next;
    });
  }, [chats, friends, user.id]);

  const sendTypingState = useCallback((isTyping) => {
    if (typingTimeoutRef.current) {
      window.clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = null;
    }
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN && typingActiveRef.current !== isTyping) {
      socket.send(JSON.stringify({ type: 'typing', is_typing: isTyping }));
    }
    typingActiveRef.current = isTyping;
  }, []);

  function handleMessageTextChange(value) {
    setMessageText(value);
    if (!value.trim()) {
      sendTypingState(false);
      return;
    }
    if (!typingActiveRef.current) sendTypingState(true);
    if (typingTimeoutRef.current) window.clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = window.setTimeout(() => sendTypingState(false), 1100);
  }

  // Load the selected chat after the effect has committed, and ignore stale responses.
  useEffect(() => {
    let cancelled = false;
    if (!selectedChat?.id) {
      Promise.resolve().then(() => {
        if (cancelled) return;
        setMessages([]);
        setLoadingMessages(false);
      });
      return () => { cancelled = true; };
    }
    Promise.resolve().then(() => {
      if (cancelled) return;
      setLoadingMessages(true);
      setHistoryPage(1);
      setHasOlder(false);
      setMessages([]);
      shouldScrollRef.current = true;
      return chatsApi.messages(selectedChat.id, 1, 50)
        .then(async (firstPage) => {
          if (cancelled) return;
          const lastPage = Math.max(1, firstPage.total_pages || 1);
          // API pages are chronological (oldest first), so open on the newest page.
          const latestPage = lastPage > 1
            ? await chatsApi.messages(selectedChat.id, lastPage, 50)
            : firstPage;
          if (cancelled) return;
          setMessages((current) => mergeMessages(current, latestPage.messages || []));
          setHistoryPage(latestPage.page || lastPage);
          setHasOlder((latestPage.page || lastPage) > 1);
        })
        .catch((err) => {
          if (cancelled) return;
          if (err.status === 401) onSessionExpired();
          else setError(friendlyError(err));
        })
        .finally(() => { if (!cancelled) setLoadingMessages(false); });
    });
    return () => { cancelled = true; };
  }, [selectedChat?.id, onSessionExpired]);

  // Connection state is reset on every chat switch, before opening its WebSocket.
  useEffect(() => {
    if (!selectedChat?.id) return undefined;
    let cancelled = false;
    let socket;
    let retryDelay = 1000;
    Promise.resolve().then(() => {
      if (!cancelled) setPartnerTyping(false);
    });
    typingActiveRef.current = false;
    if (partnerTypingTimeoutRef.current) window.clearTimeout(partnerTypingTimeoutRef.current);

    const connect = async () => {
      if (cancelled) return;
      setSocketState('connecting');
      let socketUrl;
      try {
        socketUrl = await getWebSocketUrl(selectedChat.id);
      } catch (error) {
        if (cancelled) return;
        if (error?.status === 401) {
          setSocketState('disconnected');
          return;
        }
        setSocketState('disconnected');
        reconnectRef.current = window.setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 10000);
        return;
      }
      if (cancelled) return;
      socket = new WebSocket(socketUrl);
      socketRef.current = socket;
      socket.onopen = () => { retryDelay = 1000; typingActiveRef.current = false; setSocketState('connected'); };
      socket.onmessage = (event) => {
        let payload;
        try { payload = JSON.parse(event.data); } catch { return; }
        if (payload.type === 'message_deleted') {
          setMessages((current) => current.filter((message) => message.id !== payload.message_id));
          void loadChats(selectedChat?.id);
          return;
        }
        if (payload.type === 'connection') {
          setSocketState('connected');
        } else if (payload.type === 'history') {
          setMessages((current) => mergeMessages(current, payload.messages || []));
        } else if (payload.type === 'message') {
          setMessages((current) => mergeMessages(current, [payload]));
          setChats((current) => current.map((chat) => chat.id === selectedChat.id ? { ...chat, last_message: payload, updated_at: payload.created_at } : chat).sort((a, b) => new Date(b.updated_at || b.created_at) - new Date(a.updated_at || a.created_at)));
          shouldScrollRef.current = true;
          if (payload.sender_id !== user.id) {
            setPartnerTyping(false);
            playIncomingMessageSound();
          }
        } else if (payload.type === 'group_update') {
          void loadChats(selectedChat.id);
        } else if (payload.type === 'typing' && payload.sender_id !== user.id) {
          setPartnerTyping(Boolean(payload.is_typing));
          if (partnerTypingTimeoutRef.current) window.clearTimeout(partnerTypingTimeoutRef.current);
          if (payload.is_typing) {
            partnerTypingTimeoutRef.current = window.setTimeout(() => setPartnerTyping(false), 1800);
          }
        } else if (payload.type === 'error') {
          setError(payload.message || 'Не удалось отправить сообщение.');
        }
      };
      socket.onerror = () => setSocketState('disconnected');
      socket.onclose = (closeEvent) => {
        typingActiveRef.current = false;
        if (cancelled) return;
        if (closeEvent.code === 4403) { setSocketState('disconnected'); return; }
        setSocketState('disconnected');
        reconnectRef.current = window.setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 10000);
      };
    };
    connect();
    return () => {
      cancelled = true;
      sendTypingState(false);
      if (partnerTypingTimeoutRef.current) window.clearTimeout(partnerTypingTimeoutRef.current);
      if (reconnectRef.current) window.clearTimeout(reconnectRef.current);
      if (socket) {
        socket.onclose = null;
        socket.close();
      }
      if (socketRef.current === socket) socketRef.current = null;
    };
  }, [selectedChat?.id, sendTypingState, user.id, loadChats, closeActiveCall, playIncomingMessageSound]); //сам изменил - добавил closeActiveCall

  useEffect(() => {
    if (shouldScrollRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
      shouldScrollRef.current = false;
    }
  }, [messages, selectedChat?.id]);

  async function searchUsers(event) {
    event.preventDefault();
    const query = searchText.trim();
    setError('');
    if (!query) { setSearchResults([]); return; }
    setSearching(true);
    try {
      const data = await usersApi.search(query);
      const list = Array.isArray(data) ? data : (data.users || data.results || []);
      setSearchResults(list);
      if (!list.length) setError('Пользователи не найдены.');
    } catch (err) {
      if (err.status === 401) onSessionExpired();
      else setError(friendlyError(err));
    } finally { setSearching(false); }
  }

  async function createGroup(event) {
    event.preventDefault();
    if (selectedGroupMembers.length < 2) {
      setError('Выберите как минимум двух друзей для группового чата.');
      return;
    }
    setCreatingGroup(true);
    setError('');
    try {
      const data = await chatsApi.createGroup({ name: groupName.trim(), participantIds: selectedGroupMembers });
      const chat = data.chat || data;
      setShowCreateGroup(false);
      setGroupName('');
      setSelectedGroupMembers([]);
      setMobileChatOpen(true);
      await loadChats(chat.id);
      setSelectedChat(chat);
    } catch (err) {
      if (err.status === 401) onSessionExpired();
      else setError(friendlyError(err));
    } finally { setCreatingGroup(false); }
  }

  function openGroupManage() {
    if (!selectedChat?.name) return;
    setGroupManageName(selectedChat.name);
    setSelectedGroupAdditions([]);
    setShowGroupManage(true);
    setError('');
  }

  async function saveGroupManage(event) {
    event.preventDefault();
    if (!selectedChat) return;
    const payload = {};
    if (groupManageName.trim() !== selectedChat.name) payload.name = groupManageName.trim();
    if (selectedGroupAdditions.length) payload.participant_ids = selectedGroupAdditions;
    if (!Object.keys(payload).length) {
      setError('Изменений нет.');
      return;
    }
    setGroupActionBusy(true);
    setError('');
    try {
      const data = await chatsApi.updateGroup(selectedChat.id, payload);
      const updatedChat = data.chat;
      setChats((current) => current.map((chat) => chat.id === updatedChat.id ? updatedChat : chat));
      setSelectedChat(updatedChat);
      setShowGroupManage(false);
      setSelectedGroupAdditions([]);
    } catch (err) {
      if (err.status === 401) onSessionExpired();
      else setError(friendlyError(err));
    } finally {
      setGroupActionBusy(false);
    }
  }

  async function leaveGroup() {
    if (!selectedChat) return;
    if (!window.confirm(`Выйти из группы «${selectedChat.name}»? История сообщений сохранится для остальных участников.`)) return;
    setGroupActionBusy(true);
    setError('');
    try {
      await chatsApi.leaveGroup(selectedChat.id);
      const leftChatId = selectedChat.id;
      setChats((current) => current.filter((chat) => chat.id !== leftChatId));
      setSelectedChat(null);
      setMessages([]);
      setShowGroupManage(false);
      setMobileChatOpen(false);
    } catch (err) {
      if (err.status === 401) onSessionExpired();
      else setError(friendlyError(err));
    } finally {
      setGroupActionBusy(false);
    }
  }

  async function startChat(person) {
    setError('');
    try {
      const data = await chatsApi.create(person.id);
      const chat = data.chat || data;
      setSearchResults([]);
      setSearchText('');
      setMobileChatOpen(true);
      await loadChats(chat.id);
      setSelectedChat(chat);
    } catch (err) {
      if (err.status === 401) onSessionExpired();
      else setError(friendlyError(err));
    }
  }

  async function loadOlderMessages() {
    if (!selectedChat || loadingOlder || !hasOlder) return;
    setLoadingOlder(true);
    const nextPage = historyPage - 1;
    if (nextPage < 1) { setHasOlder(false); return; }
    try {
      const data = await chatsApi.messages(selectedChat.id, nextPage, 50);
      setMessages((current) => mergeMessages(current, data.messages || []));
      setHistoryPage(data.page || nextPage);
      setHasOlder((data.page || nextPage) > 1);
    } catch (err) {
      if (err.status === 401) onSessionExpired();
      else setError(friendlyError(err));
    } finally { setLoadingOlder(false); }
  }

  async function sendMessage(event) {
    event.preventDefault();
    const content = messageText.trim();
    const socket = socketRef.current;
    if (!content && !selectedFile) return;
    if (content.length > 5000) {
      setError('Сообщение не должно превышать 5000 символов.');
      return;
    }
    setError('');
    sendTypingState(false);
    if (selectedFile) {
      if (!selectedChat?.id || uploadBusy) return;
      setUploadBusy(true);
      try {
        await uploadAttachment(selectedChat.id, selectedFile, content);
        setMessageText('');
        setSelectedFile(null);
        if (fileInputRef.current) fileInputRef.current.value = '';
        shouldScrollRef.current = true;
      } catch (err) {
        if (err.status === 401) onSessionExpired();
        else setError(friendlyError(err));
      } finally {
        setUploadBusy(false);
      }
      messageInputRef.current?.focus();
      return;
    }
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      setError('Нет соединения. Подождите восстановления связи и попробуйте снова.');
      return;
    }
    socket.send(JSON.stringify({ type: 'message', content }));
    setMessageText('');
    shouldScrollRef.current = true;
    messageInputRef.current?.focus();
  }

  const partner = selectedChat ? getChatPartner(selectedChat, user.id) : null;

  return (
    <main className="messenger-shell">
      <aside className={`sidebar${mobileChatOpen ? ' sidebar-hidden-mobile' : ''}`}>
        <header className="sidebar-header">
          <div className="brand-lockup"><img className="brand-icon" src={`${import.meta.env.BASE_URL}kpeslo-icon.png`} alt="" /><span>KPESLO</span></div>
          <button className="icon-button" type="button" title="Выйти из аккаунта" aria-label="Выйти из аккаунта" onClick={onLogout}>↗</button>
        </header>
        <button type="button" className="profile-strip profile-strip-button" onClick={() => { setProfileUsername(user.username || ''); setProfileEmail(user.email || ''); setProfileBirthDate(user.date_of_birth || ''); setProfileAbout(user.about_me || ''); setProfilePhoto(null); setRemoveProfilePhoto(false); setProfileError(''); setShowProfile(true); }}><Avatar name={user.username} photoUrl={user.photo_url} /><span className="profile-copy"><strong>{user.username}</strong><span>Мой профиль · изменить</span></span><span className="online-dot" title="В сети" /></button>
        <form className="search-form" onSubmit={searchUsers}>
          <label className="sr-only" htmlFor="user-search">Найти пользователя</label>
          <span className="search-symbol">⌕</span>
          <input id="user-search" value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="Найти собеседника…" maxLength={100} />
          {searchText && <button type="button" className="clear-search" onClick={() => { setSearchText(''); setSearchResults([]); }} aria-label="Очистить поиск">×</button>}
          <button type="submit" className="search-submit" disabled={searching} aria-label="Искать">{searching ? '…' : '→'}</button>
        </form>
        {searchResults.length > 0 && <section className="search-results">
          <div className="section-heading"><span>Результаты поиска</span><button type="button" onClick={() => setSearchResults([])}>Скрыть</button></div>
          {searchResults.map((person) => {
            const isFriend = friends.some((friend) => friend.id === person.id);
            const outgoing = outgoingRequests.find((item) => item.user.id === person.id);
            const incoming = incomingRequests.find((item) => item.user.id === person.id);
            return <div className="person-result" key={person.id}>
              <Avatar name={person.username} photoUrl={person.photo_url} />
              <div className="person-result-main">
                <button type="button" className="person-name-button" onClick={() => startChat(person)}>{person.username}</button>
                <span className="person-result-about">О себе: {person.about_me?.trim() || 'не указано'}</span>
              </div>
              {presenceByUserId[person.id]?.is_online && <i className="presence-dot" title="В сети" />}
              {isFriend ? <span className="friend-state">Друг</span> : incoming ? <button type="button" className="friend-action" disabled={friendActionBusy === incoming.id} onClick={() => runFriendAction(incoming.id, () => friendsApi.accept(incoming.id))}>Принять</button> : outgoing ? <span className="friend-state">Заявка отправлена</span> : <button type="button" className="friend-action" disabled={friendActionBusy === `user-${person.id}`} onClick={() => runFriendAction(`user-${person.id}`, () => friendsApi.sendRequest(person.id))}>Добавить</button>}
            </div>;
          })}
        </section>}
        {incomingRequests.length > 0 && <section className="friends-panel">
          <div className="section-heading"><span>Заявки вам</span><span className="count-pill">{incomingRequests.length}</span></div>
          {incomingRequests.map((item) => <div className="friend-line" key={item.id}><Avatar name={item.user.username} photoUrl={item.user.photo_url} /><span className="friend-line-name">{item.user.username}</span><button type="button" className="friend-action" disabled={friendActionBusy === item.id} onClick={() => runFriendAction(item.id, () => friendsApi.accept(item.id))}>✓</button><button type="button" className="friend-muted-action" disabled={friendActionBusy === item.id} onClick={() => runFriendAction(item.id, () => friendsApi.reject(item.id))}>×</button></div>)}
        </section>}
        {outgoingRequests.length > 0 && <section className="friends-panel">
          <div className="section-heading"><span>Отправленные заявки</span><span className="count-pill">{outgoingRequests.length}</span></div>
          {outgoingRequests.map((item) => <div className="friend-line" key={item.id}><Avatar name={item.user.username} photoUrl={item.user.photo_url} /><span className="friend-line-name">{item.user.username}</span><button type="button" className="friend-muted-action" title="Отменить заявку" disabled={friendActionBusy === item.id} onClick={() => runFriendAction(item.id, () => friendsApi.cancel(item.id))}>×</button></div>)}
        </section>}
        {friends.length > 0 && <section className="friends-panel">
          <div className="section-heading"><span>Друзья</span><span className="count-pill">{friends.length}</span></div>
          {friends.map((person) => <div className="friend-line" key={person.id}><button type="button" className="friend-line-main" onClick={() => startChat(person)}><Avatar name={person.username} photoUrl={person.photo_url} /><span className="friend-line-name">{person.username}</span>{presenceByUserId[person.id]?.is_online && <i className="presence-dot" title="В сети" />}<span className="result-arrow">↗</span></button><button type="button" className="friend-remove-button" title={`Удалить ${person.username} из друзей`} disabled={friendActionBusy === `remove-${person.id}`} onClick={() => removeFriend(person)}>×</button></div>)}
        </section>}
        <div className="group-create-row"><button type="button" className="group-create-button" onClick={() => { setShowCreateGroup(true); setError(''); }}>＋ Создать группу</button><button type="button" className="call-history-button" onClick={() => { setShowCallHistory(true); void loadCallHistory(1, false); }}>◷ История звонков</button></div>
        <div className="section-heading chats-heading"><span>Сообщения</span><span className="count-pill">{chats.length}</span></div>
        <div className="chat-list">
          {loadingChats && chats.length === 0 && <p className="empty-state">Загружаем чаты…</p>}
          {!loadingChats && chats.length === 0 && searchResults.length === 0 && <div className="empty-state"><span className="empty-icon">✳</span><strong>Пока нет чатов</strong><span>Найдите пользователя выше, чтобы начать беседу.</span></div>}
          {chats.map((chat) => {
            const person = getChatPartner(chat, user.id);
            const displayName = chat.name || person.username;
            return <button type="button" key={chat.id} className={`chat-row${selectedChat?.id === chat.id ? ' selected' : ''}`} onClick={() => { setSelectedChat(chat); setMobileChatOpen(true); setError(''); }}>
              <span className="chat-row-avatar-wrap"><Avatar name={displayName} large photoUrl={!chat.name ? person.photo_url : null} />{!chat.name && presenceByUserId[person.id]?.is_online && <i className="presence-dot presence-dot-avatar" title="В сети" />}</span>
              <span className="chat-row-content"><span className="chat-row-top"><strong>{displayName}</strong><time>{formatTime(chat.last_message?.created_at || chat.updated_at)}</time></span><span className="chat-preview">{chat.last_message?.content || (chat.last_message?.attachments?.length ? `📎 ${chat.last_message.attachments[0].name}` : chat.name ? 'Групповой чат' : 'Начните беседу')}</span></span>
            </button>;
          })}
        </div>
        <footer className="sidebar-footer"><span className="footer-status-dot" /> Вы вошли как <strong>{user.username}</strong></footer>
      </aside>

      <section className={`conversation${mobileChatOpen ? ' conversation-open-mobile' : ''}`}>
        {selectedChat && partner ? <>
          <header className="conversation-header">
            <button type="button" className="back-button" onClick={() => setMobileChatOpen(false)} aria-label="К списку чатов">←</button>
            <div className="conversation-avatar-stack"><Avatar name={selectedChat.name || partner.username} large photoUrl={!selectedChat.name ? partner.photo_url : null} />{!selectedChat.name && partner.about_me && <span className="conversation-about">{partner.about_me}</span>}</div>
            <div className="conversation-person"><strong>{selectedChat.name || partner.username}</strong><span className={partnerTyping ? 'typing-label' : ''}>{selectedChat.name ? `${selectedChat.participants?.length || 0} участника` : partnerTyping ? `${partner.username} печатает…` : presenceByUserId[partner.id]?.is_online ? <><i className="presence-dot" />В сети</> : formatLastSeen(presenceByUserId[partner.id]?.last_seen_at || partner.last_seen)}</span></div>
            <div className="group-header-actions"><button type="button" className="chat-mute-trigger" title={chatMuted ? "Включить уведомления чата" : "Отключить уведомления чата"} aria-label={chatMuted ? "Включить уведомления чата" : "Отключить уведомления чата"} onClick={() => void toggleChatMute()} disabled={chatMuteBusy || !chatMuteLoaded}>{chatMuted ? "🔕" : "🔔"}</button>{!selectedChat.name ? <><button type="button" className="call-button" title="Аудиозвонок" aria-label="Начать аудиозвонок" onClick={() => void startCall('audio')} disabled={Boolean(activeCall) || socketState !== 'connected'}>☎</button><button type="button" className="call-button" title="Видеозвонок" aria-label="Начать видеозвонок" onClick={() => void startCall('video')} disabled={Boolean(activeCall) || socketState !== 'connected'}>🎦</button></> : <><button type="button" className="group-info-trigger" title="Информация о группе" aria-label="Информация о группе" onClick={() => setShowGroupInfo(true)}>ⓘ</button><button type="button" className="header-more" title="Управление группой" aria-label="Управление группой" onClick={openGroupManage}>•••</button></>}</div>
          </header>
          <div className="messages-area">
            <div className="conversation-date"><span>История переписки</span></div>
            {hasOlder && <button type="button" className="load-older" onClick={loadOlderMessages} disabled={loadingOlder}>{loadingOlder ? 'Загружаем…' : 'Загрузить предыдущие сообщения'}</button>}
            {loadingMessages && messages.length === 0 && <p className="messages-placeholder">Загружаем сообщения…</p>}
            {!loadingMessages && messages.length === 0 && <div className="empty-conversation"><div className="empty-conversation-icon">✳</div><h2>Начните беседу</h2><p>Напишите первое сообщение — оно появится здесь.</p></div>}
            {messages.map((message) => {
              const own = message.sender_id === user.id;
              return <div className={`message-line${own ? ' message-own' : ''}`} key={message.id}>
                {!own && <Avatar name={message.sender_username || partner.username} photoUrl={message.sender_photo_url} />}
                <div className="message-content"><div className="message-author">{own ? 'Вы' : message.sender_username || partner.username}</div>{message.content && <div className="message-bubble">{message.content}</div>}{(message.attachments || []).map((attachment) => <AuthenticatedAttachment attachment={attachment} key={attachment.id} />)}<div className="message-actions">{own && <button type="button" className="message-delete-button" onClick={() => deleteMessage(message)} aria-label="Удалить сообщение" title="Удалить сообщение">×</button>}<time className="message-time">{formatTime(message.created_at)}</time></div></div>
              </div>;
            })}
            <div ref={messagesEndRef} />
          </div>
          {error && <div className="inline-error" role="alert"><span>{error}</span><button type="button" onClick={() => setError('')} aria-label="Закрыть сообщение">×</button></div>}
          {selectedFile && <div className={`selected-file${selectedFilePreview ? ' selected-image-file' : ''}`}>{selectedFilePreview && <img src={selectedFilePreview} alt="Предпросмотр выбранного изображения" className="selected-image-preview" />}<span>📎 {selectedFile.name} · {formatFileSize(selectedFile.size)}</span><button type="button" onClick={() => { setSelectedFile(null); if (fileInputRef.current) fileInputRef.current.value = ''; }} aria-label="Убрать файл">×</button></div>}
          <form className="composer" onSubmit={sendMessage}>
            <input ref={fileInputRef} className="file-input-hidden" type="file" accept=".png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip" onChange={(event) => { const file = event.target.files?.[0] || null; if (file && file.size > 10 * 1024 * 1024) { setError('Максимальный размер файла — 10 МБ.'); event.target.value = ''; return; } setSelectedFile(file); setError(''); }} aria-label="Выбрать файл" />
            <button type="button" className="attach-button" onClick={() => fileInputRef.current?.click()} disabled={uploadBusy} aria-label="Прикрепить файл" title="Прикрепить файл">＋</button>
            <textarea ref={messageInputRef} value={messageText} onChange={(e) => handleMessageTextChange(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(e); } }} placeholder={socketState === 'connected' ? 'Напишите сообщение…' : 'Ожидаем соединения…'} maxLength={5000} rows={1} aria-label="Текст сообщения" />
            <span className="character-count">{messageText.length > 4500 ? `${messageText.length}/5000` : ''}</span>
            <button type="submit" className="send-button" disabled={uploadBusy || (!messageText.trim() && !selectedFile) || (!selectedFile && socketState !== 'connected')} aria-label="Отправить сообщение">{uploadBusy ? '…' : '↑'}</button>
          </form>
          <div className="composer-hint">Enter — отправить · Shift + Enter — новая строка · Файлы до 10 МБ</div>
        </> : <div className="welcome-pane"><div className="welcome-art"><span className="welcome-bubble bubble-one">Привет!</span><span className="welcome-bubble bubble-two">Как дела?</span><span className="welcome-spark">✳</span></div><h1>Ваше пространство для бесед</h1><p>Выберите чат или найдите пользователя, чтобы начать общение.</p></div>}
      </section>
      {error && !selectedChat && <div className="toast-error" role="alert"><span>{error}</span><button type="button" onClick={() => setError('')}>×</button></div>}
      {activeCall && <div className="call-backdrop" role="dialog" aria-modal="true" aria-label={activeCall.kind === 'video' ? 'Видеозвонок' : 'Аудиозвонок'}>
        <div className={`call-panel${activeCall.kind === 'video' ? ' call-panel-video' : ''}`}>
          <div className="call-panel-heading"><div><strong>{activeCall.kind === 'video' ? 'Видеозвонок' : 'Аудиозвонок'}</strong><span>{activeCall.peerName}</span></div>{activeCall.incoming ? <span className="call-status">Входящий звонок</span> : <span className="call-status">{activeCall.status === 'calling' ? 'Вызов…' : activeCall.status === 'connecting' ? 'Соединение…' : 'На связи'}</span>}</div>
          {activeCall.kind === 'video' && <div className="call-video-stage"><video ref={remoteCallMediaRef} className="call-remote-video" autoPlay playsInline /><video ref={localCallMediaRef} className="call-local-video" autoPlay playsInline muted /></div>}
          {activeCall.kind === 'audio' && <audio ref={remoteCallMediaRef} autoPlay />}
          {activeCall.incoming ? <div className="call-actions"><button type="button" className="call-accept" onClick={() => void acceptCall()}>Принять</button><button type="button" className="call-reject" onClick={rejectCall}>Отклонить</button></div> : <div className="call-actions"><button type="button" className="call-reject" onClick={() => closeActiveCall(true)}>Завершить</button></div>}
        </div>
      </div>}
      {showProfile && <div className="group-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !profileBusy) setShowProfile(false); }}>
        <form className="group-modal profile-modal" onSubmit={async (event) => {
          event.preventDefault(); setProfileBusy(true); setProfileError('');
          try {
            const result = await updateProfile({ username: profileUsername.trim(), email: profileEmail.trim(), date_of_birth: profileBirthDate, about_me: profileAbout, photo: profilePhoto, remove_photo: removeProfilePhoto });
            onUserUpdated(result.user); setShowProfile(false);
          } catch (err) { if (err.status === 401) onSessionExpired(); else setProfileError(friendlyError(err)); }
          finally { setProfileBusy(false); }
        }}>
          <div className="group-modal-heading"><div><h2>Мой профиль</h2><p>Измените данные аккаунта и фотографию.</p></div><button type="button" className="friend-muted-action" onClick={() => setShowProfile(false)} disabled={profileBusy} aria-label="Закрыть">×</button></div>
          <div className="profile-photo-row"><Avatar name={user.username} large photoUrl={profilePhotoPreview || (removeProfilePhoto ? null : user.photo_url)} /><label className="profile-photo-control">{profilePhoto ? profilePhoto.name : 'Выбрать фотографию'}<input type="file" accept="image/jpeg,image/png,image/gif,image/webp" onChange={(event) => { setProfilePhoto(event.target.files?.[0] || null); setRemoveProfilePhoto(false); }} disabled={profileBusy} /></label>{user.photo_url && <button type="button" className="profile-remove-photo" onClick={() => { setProfilePhoto(null); setRemoveProfilePhoto(true); }} disabled={profileBusy}>Удалить фото</button>}</div>
          <label className="group-name-label" htmlFor="profile-username">Имя пользователя</label><input id="profile-username" className="group-name-input" value={profileUsername} onChange={(event) => setProfileUsername(event.target.value)} maxLength={150} required />
          <label className="group-name-label" htmlFor="profile-email">Электронная почта</label><input id="profile-email" className="group-name-input" type="email" value={profileEmail} onChange={(event) => setProfileEmail(event.target.value)} />
          <label className="group-name-label" htmlFor="profile-birth-date">Дата рождения</label><input id="profile-birth-date" className="group-name-input" type="date" max={new Date().toISOString().slice(0, 10)} value={profileBirthDate} onChange={(event) => setProfileBirthDate(event.target.value)} /><label className="group-name-label" htmlFor="profile-about">О себе <span className="optional">необязательно</span></label><textarea id="profile-about" className="profile-about-input" value={profileAbout} onChange={(event) => setProfileAbout(event.target.value)} maxLength={10000} rows={5} placeholder="Расскажите немного о себе…" />
          <div className="profile-notifications">
            <div className="profile-notifications-copy"><strong>Уведомления</strong><span>{pushState === 'enabled' ? 'Входящие push-уведомления разрешены.' : pushState === 'denied' ? 'Разрешение заблокировано браузером.' : pushState === 'unavailable' ? 'Push пока не настроен на сервере.' : pushState === 'unsupported' ? 'Этот браузер не поддерживает Web Push.' : 'Разрешите push-уведомления для работы в фоне.'}</span></div>
            {pushState === 'enabled' ? <button type="button" className="profile-remove-photo" onClick={() => void disablePushNotifications()} disabled={pushBusy || profileBusy}>{pushBusy ? '…' : 'Отключить'}</button> : <button type="button" className="group-submit-button" onClick={() => void enablePushNotifications()} disabled={pushBusy || profileBusy || pushState === 'unsupported' || pushState === 'unavailable' || pushState === 'denied'}>{pushBusy ? 'Подключаем…' : 'Разрешить уведомления'}</button>}
          </div>
          <div className="notification-preference-list">
            <label className="notification-preference"><span><strong>Новые сообщения</strong><small>Push, когда KPESLO не открыта в этом чате</small></span><input type="checkbox" checked={notificationSettings.messages_enabled} disabled={!notificationSettingsLoaded || Boolean(notificationSettingsBusy) || profileBusy} onChange={(event) => void updateNotificationSetting('messages_enabled', event.target.checked)} /></label>
            <label className="notification-preference"><span><strong>Входящие звонки</strong><small>Push-уведомления о звонках</small></span><input type="checkbox" checked={notificationSettings.calls_enabled} disabled={!notificationSettingsLoaded || Boolean(notificationSettingsBusy) || profileBusy} onChange={(event) => void updateNotificationSetting('calls_enabled', event.target.checked)} /></label>
            <label className="notification-preference"><span><strong>Звуковые сигналы</strong><small>Короткий звук при новом сообщении в открытой переписке</small></span><input type="checkbox" checked={notificationSettings.sound_enabled} disabled={!notificationSettingsLoaded || Boolean(notificationSettingsBusy) || profileBusy} onChange={(event) => void updateNotificationSetting('sound_enabled', event.target.checked)} /></label>
          </div>
          {notificationSettingsError && <p className="alert alert-error" role="alert">{notificationSettingsError}</p>}
          {pushError && <p className="alert alert-error" role="alert">{pushError}</p>}
          {profileError && <p className="alert alert-error" role="alert">{profileError}</p>}
          <div className="group-modal-actions"><button type="button" className="group-cancel-button" onClick={() => setShowProfile(false)} disabled={profileBusy}>Отмена</button><button type="submit" className="group-submit-button" disabled={profileBusy || !profileUsername.trim()}>{profileBusy ? 'Сохраняем…' : 'Сохранить'}</button></div>
        </form>
      </div>}
      {showGroupInfo && selectedChat?.name && <div className="group-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowGroupInfo(false); }}>
        <section className="group-modal group-info-modal" role="dialog" aria-modal="true" aria-labelledby="group-info-title">
          <div className="group-modal-heading"><div><h2 id="group-info-title">Информация о группе</h2><p>Название, дата создания и список участников.</p></div><button type="button" className="friend-muted-action" onClick={() => setShowGroupInfo(false)} aria-label="Закрыть">×</button></div>
          <div className="group-info-summary"><Avatar name={selectedChat.name} large /><div><strong>{selectedChat.name}</strong><span>{selectedChat.participants?.length || 0} участников</span>{selectedChat.created_at && <span>Создана {new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(selectedChat.created_at))}</span>}</div></div>
          <div className="group-info-members"><strong>Участники группы</strong>
            {[...(selectedChat.participants || [])].sort((a, b) => (a.id === user.id ? -1 : b.id === user.id ? 1 : a.username.localeCompare(b.username, 'ru'))).map((member) => {
              const presence = presenceByUserId[member.id];
              const isOnline = Boolean(presence?.is_online);
              const status = member.id === user.id ? 'Вы' : isOnline ? 'В сети' : formatLastSeen(presence?.last_seen_at || member.last_seen);
              return <div className="group-info-member" key={member.id}><Avatar name={member.username} photoUrl={member.photo_url} /><div className="group-info-member-details"><strong>{member.username}{member.id === user.id ? ' (вы)' : ''}</strong><span>{status}</span></div>{isOnline && member.id !== user.id && <i className="presence-dot" aria-label="В сети" />}</div>;
            })}
          </div>
          <div className="group-modal-actions"><button type="button" className="group-cancel-button" onClick={() => setShowGroupInfo(false)}>Закрыть</button><button type="button" className="group-submit-button" onClick={() => { setShowGroupInfo(false); openGroupManage(); }}>Управление группой</button></div>
        </section>
      </div>}
      {showGroupManage && selectedChat && <div className="group-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !groupActionBusy) setShowGroupManage(false); }}>
        <form className="group-modal" onSubmit={saveGroupManage}>
          <div className="group-modal-heading"><div><h2>Управление группой</h2><p>Переименуйте группу или добавьте друзей. Участники: {selectedChat.participants?.length || 0}.</p></div><button type="button" className="friend-muted-action" onClick={() => setShowGroupManage(false)} disabled={groupActionBusy} aria-label="Закрыть">×</button></div>
          <label className="group-name-label" htmlFor="group-manage-name">Название группы</label>
          <input id="group-manage-name" className="group-name-input" value={groupManageName} onChange={(event) => setGroupManageName(event.target.value)} maxLength={100} required />
          <div className="group-member-picker"><strong>Добавить друзей</strong>
            {friends.filter((friend) => !(selectedChat.participants || []).some((member) => member.id === friend.id)).length === 0 ? <p className="empty-state">Все ваши друзья уже в группе.</p> : friends.filter((friend) => !(selectedChat.participants || []).some((member) => member.id === friend.id)).map((friend) => <label className="group-member-option" key={friend.id}><input type="checkbox" checked={selectedGroupAdditions.includes(friend.id)} onChange={(event) => setSelectedGroupAdditions((current) => event.target.checked ? [...current, friend.id] : current.filter((id) => id !== friend.id))} /><Avatar name={friend.username} photoUrl={friend.photo_url} /><span>{friend.username}</span></label>)}
          </div>
          <div className="group-modal-actions group-manage-actions"><button type="button" className="group-leave-button" onClick={leaveGroup} disabled={groupActionBusy}>Выйти из группы</button><span className="group-actions-spacer" /><button type="button" className="group-cancel-button" onClick={() => setShowGroupManage(false)} disabled={groupActionBusy}>Отмена</button><button type="submit" className="group-submit-button" disabled={groupActionBusy || !groupManageName.trim() || (groupManageName.trim() === selectedChat.name && selectedGroupAdditions.length === 0)}>{groupActionBusy ? 'Сохраняем…' : 'Сохранить'}</button></div>
        </form>
      </div>}
      {showCallHistory && <div className="group-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowCallHistory(false); }}>
        <section className="group-modal call-history-modal" role="dialog" aria-modal="true" aria-labelledby="call-history-title">
          <div className="group-modal-heading"><div><h2 id="call-history-title">История звонков</h2><p>Последние звонки, их тип, статус и длительность.</p></div><button type="button" className="friend-muted-action" onClick={() => setShowCallHistory(false)} aria-label="Закрыть историю звонков">×</button></div>
          {callHistoryError && <p className="alert alert-error" role="alert">{callHistoryError}</p>}
          {callHistoryLoading && callHistory.length === 0 && <p className="empty-state">Загружаем историю звонков…</p>}
          {!callHistoryLoading && callHistory.length === 0 && !callHistoryError && <div className="empty-state"><span className="empty-icon">☎</span><strong>Звонков пока нет</strong><span>Совершённые и пропущенные звонки появятся здесь.</span></div>}
          <div className="call-history-list">
            {callHistory.map((call) => <article className="call-history-item" key={call.id}>
              <span className={`call-history-icon ${call.direction === 'incoming' ? 'incoming' : 'outgoing'}`} aria-hidden="true">{call.direction === 'incoming' ? '↙' : '↗'}</span>
              <div className="call-history-details"><strong>{call.peer_username || 'Удалённый пользователь'}</strong><span>{call.call_kind_label || (call.call_kind === 'video' ? 'Видеозвонок' : 'Аудиозвонок')} · {call.direction === 'incoming' ? 'Входящий' : 'Исходящий'}</span><span>{formatCallDate(call.started_at)}</span></div>
              <div className="call-history-result"><strong className={`call-history-status status-${call.status}`}>{call.status_label}</strong><span>{call.status === 'completed' ? formatCallDuration(call.duration_seconds) : call.answered_at ? formatCallDuration(call.duration_seconds) : '—'}</span></div>
            </article>)}
          </div>
          {callHistoryHasMore && <button type="button" className="call-history-more" onClick={() => void loadCallHistory(callHistoryPage + 1, true)} disabled={callHistoryLoading}>{callHistoryLoading ? 'Загружаем…' : 'Загрузить ещё'}</button>}
          <div className="group-modal-actions"><button type="button" className="group-cancel-button" onClick={() => setShowCallHistory(false)}>Закрыть</button><button type="button" className="group-submit-button" onClick={() => void loadCallHistory(1, false)} disabled={callHistoryLoading}>{callHistoryLoading ? 'Обновляем…' : 'Обновить'}</button></div>
        </section>
      </div>}
      {showCreateGroup && <div className="group-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowCreateGroup(false); }}>
        <form className="group-modal" onSubmit={createGroup}>
          <div className="group-modal-heading"><div><h2>Новая группа</h2><p>Выберите друзей, с которыми хотите общаться.</p></div><button type="button" className="friend-muted-action" onClick={() => setShowCreateGroup(false)} aria-label="Закрыть">×</button></div>
          <label className="group-name-label" htmlFor="group-name">Название группы</label>
          <input id="group-name" className="group-name-input" value={groupName} onChange={(event) => setGroupName(event.target.value)} maxLength={100} placeholder="Например, Друзья" required />
          <div className="group-member-picker"><strong>Участники ({selectedGroupMembers.length})</strong>
            {friends.length === 0 ? <p className="empty-state">Сначала добавьте друзей через поиск пользователей.</p> : friends.map((friend) => <label className="group-member-option" key={friend.id}><input type="checkbox" checked={selectedGroupMembers.includes(friend.id)} onChange={(event) => setSelectedGroupMembers((current) => event.target.checked ? [...current, friend.id] : current.filter((id) => id !== friend.id))} /><Avatar name={friend.username} photoUrl={friend.photo_url} /><span>{friend.username}</span></label>)}
          </div>
          <div className="group-modal-actions"><button type="button" className="group-cancel-button" onClick={() => setShowCreateGroup(false)}>Отмена</button><button type="submit" className="group-submit-button" disabled={creatingGroup || !groupName.trim() || selectedGroupMembers.length < 2}>{creatingGroup ? 'Создаём…' : 'Создать группу'}</button></div>
        </form>
      </div>}
    </main>
  );
}

function App() {
  const [user, setUser] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [sessionError, setSessionError] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const loadSession = async () => {
      if (!getAuthToken()) return;
      try {
        const data = await authApi.me({ signal: controller.signal });
        if (active) setUser(data.user);
      } catch (err) {
        if (!active || controller.signal.aborted) return;
        if (err.status !== 401) setSessionError(friendlyError(err));
      }
    };
    void loadSession().finally(() => { if (active) setCheckingSession(false); });
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  const expireSession = useCallback(() => {
    clearAuthToken();
    setUser(null);
    setSessionError('Срок действия токена истёк или он был отозван. Войдите снова.');
  }, []);

  useEffect(() => {
    const handleAuthExpired = () => expireSession();
    window.addEventListener('beseda:auth-expired', handleAuthExpired);
    return () => window.removeEventListener('beseda:auth-expired', handleAuthExpired);
  }, [expireSession]);

  async function logout() {
    setLoggingOut(true);
    try {
      await authApi.logout();
      setSessionError('');
    } catch (err) {
      setSessionError(friendlyError(err));
    } finally {
      clearAuthToken();
      setUser(null);
      setLoggingOut(false);
    }
  }

  if (checkingSession) return <main className="boot-screen"><img className="brand-icon" src={`${import.meta.env.BASE_URL}kpeslo-icon.png`} alt="" /><span>Открываем KPESLO…</span></main>;
  if (!user) return <><AuthScreen onAuthenticated={(nextUser) => { setUser(nextUser); setSessionError(''); }} />{sessionError && <div className="auth-global-error" role="alert">{sessionError}</div>}</>;
  return <><Messenger user={user} onLogout={logout} onSessionExpired={expireSession} onUserUpdated={setUser} />{loggingOut && <div className="logout-overlay">Завершаем сеанс…</div>}{sessionError && <div className="auth-global-error" role="alert">{sessionError}<button type="button" onClick={() => setSessionError('')}>×</button></div>}</>;
}

export default App;
