import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { apiReady, getToken, request, storeToken } from '../api';
import {
  captureAvailable, getCaptureState, configureCapture, readDetectedPayments,
  subscribeDetectedPayments, clearCaptureSession, setCapturePreferences,
} from '../messageCapture';

export function useSaasService() {
  const [config, setConfig] = useState(null);
  const [account, setAccount] = useState(null);
  const [subscriptionReceivedAt, setSubscriptionReceivedAt] = useState(Date.now());
  const [receipts, setReceipts] = useState([]);
  const [capture, setCapture] = useState({ available: false, active: false });
  const [captureIssue, setCaptureIssue] = useState('');
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const token = useRef(null);
  const generation = useRef(0);
  const refreshSequence = useRef(0);
  const nativeOperations = useRef(Promise.resolve());
  const mutation = useRef(false);
  const mounted = useRef(true);
  const current = (epoch, sequence) => mounted.current && epoch === generation.current
    && (sequence === undefined || sequence === refreshSequence.current);
  const nativeAction = useCallback((epoch, sequence, action) => {
    const operation = nativeOperations.current.catch(() => {}).then(() => {
      if (!mounted.current || epoch !== generation.current
        || (sequence !== undefined && sequence !== refreshSequence.current)) return null;
      return action();
    });
    nativeOperations.current = operation.catch(() => {});
    return operation;
  }, []);

  const refreshDevice = useCallback(async (snapshot, currentToken, epoch, sequence) => {
    if (!captureAvailable || !snapshot || !currentToken) {
      const state = await getCaptureState();
      if (current(epoch, sequence)) setCapture(state);
      return;
    }
    try {
      if (snapshot.subscription?.accessAllowed) {
        const signedConfig = await request('/v1/device/config', { token: currentToken });
        if (!current(epoch, sequence)) return;
        await nativeAction(epoch, sequence, () => configureCapture({ signedConfig: signedConfig.token, preferences: snapshot.settings }));
      } else {
        await nativeAction(epoch, sequence, () => setCapturePreferences({ ...snapshot.settings, enabled: false }));
      }
      if (!current(epoch, sequence)) return;
      const [state, rows] = await Promise.all([getCaptureState(), readDetectedPayments()]);
      if (current(epoch, sequence)) {
        setCapture(state); setReceipts(rows); setCaptureIssue('');
      }
    } catch (failure) {
      if (current(epoch, sequence)) {
        if (failure.status === 401) {
          generation.current += 1; token.current = null;
          setAccount(null); setReceipts([]); setCaptureIssue('');
          setCapture({ available: captureAvailable, active: false, enabled: false });
          await Promise.allSettled([storeToken(null), nativeAction(generation.current, undefined, clearCaptureSession)]);
          throw failure;
        }
        if (failure.status === 402) {
          await nativeAction(epoch, sequence, () => setCapturePreferences({ enabled: false }));
          if (!current(epoch, sequence)) return;
          setAccount((previous) => previous ? { ...previous, subscription: {
            ...previous.subscription, accessAllowed: false, status: 'expired',
          } } : previous);
        }
        setCaptureIssue(failure.code || 'CAPTURE_SETUP_REQUIRED');
        const state = await getCaptureState().catch(() => ({ available: true, active: false }));
        if (current(epoch, sequence)) setCapture(state);
      }
    }
  }, [nativeAction]);

  const refresh = useCallback(async () => {
    const epoch = generation.current;
    const sequence = ++refreshSequence.current;
    const currentToken = token.current;
    if (!apiReady) return;
    const publicConfig = await request('/v1/app-config');
    if (!current(epoch, sequence)) return;
    setConfig(publicConfig);
    if (!currentToken) {
      await nativeAction(epoch, sequence, clearCaptureSession);
      return;
    }
    try {
      const snapshot = await request('/v1/me', { token: currentToken });
      if (!current(epoch, sequence)) return;
      setAccount(snapshot); setSubscriptionReceivedAt(Date.now());
      await refreshDevice(snapshot, currentToken, epoch, sequence);
      return snapshot;
    } catch (failure) {
      if (failure.status === 401 && current(epoch, sequence)) {
        generation.current += 1; token.current = null;
        if (mounted.current) { setAccount(null); setReceipts([]); }
        await Promise.allSettled([storeToken(null), nativeAction(generation.current, undefined, clearCaptureSession)]);
      }
      throw failure;
    }
  }, [refreshDevice, nativeAction]);

  useEffect(() => {
    mounted.current = true;
    const epoch = generation.current;
    (async () => {
      try {
        let restored;
        try { restored = await getToken(); }
        catch (failure) {
          await nativeAction(epoch, undefined, clearCaptureSession);
          throw failure;
        }
        if (!current(epoch)) return;
        token.current = restored;
        if (!restored) await nativeAction(epoch, undefined, clearCaptureSession);
        await refresh();
      } catch (failure) { if (mounted.current) setError(failure); }
      finally { if (mounted.current) setLoading(false); }
    })();
    const off = subscribeDetectedPayments(async () => {
      const captureEpoch = generation.current;
      if (!token.current) return;
      const [state, rows] = await Promise.all([getCaptureState(), readDetectedPayments()]).catch(() => [null, null]);
      if (mounted.current && captureEpoch === generation.current && state) {
        setCapture(state); setReceipts(rows);
      }
    });
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active' && token.current && !mutation.current) void refresh().catch((failure) => { if (mounted.current) setError(failure); });
    });
    // Renew a short-lived signed entitlement while the app remains open.
    const interval = setInterval(() => {
      if (token.current && !mutation.current && AppState.currentState !== 'background') void refresh().catch(() => {});
    }, 5 * 60_000);
    return () => {
      mounted.current = false; generation.current += 1;
      off(); listener.remove(); clearInterval(interval);
    };
  }, [refresh, nativeAction]);

  const perform = useCallback(async (label, action) => {
    if (mutation.current) return null;
    refreshSequence.current += 1;
    mutation.current = true; setBusy(label); setError(null);
    try { return await action(); }
    catch (failure) { if (mounted.current) setError(failure); return null; }
    finally { mutation.current = false; if (mounted.current) setBusy(''); }
  }, []);

  const sendCode = (name, phone) => perform('sendCode', () => request('/v1/auth/start', {
    method: 'POST', body: { phone, ...(typeof name === 'string' && name.trim() ? { name: name.trim() } : {}) },
  }));

  const verifyCode = (challenge, code) => perform('verifyCode', async () => {
    const epoch = generation.current;
    const result = await request('/v1/auth/verify', {
      method: 'POST', body: { challenge, code, deviceLabel: 'Gebi ' + (captureAvailable ? 'Android' : 'web') },
    });
    if (!current(epoch)) return null;
    // A successful sign-in may replace a restored account whose refresh failed.
    // Drain old native work and remove its entitlement before exposing the new identity.
    await nativeAction(epoch, undefined, clearCaptureSession);
    if (!current(epoch)) return null;
    await storeToken(result.token);
    if (!current(epoch)) return null;
    token.current = result.token;
    setReceipts([]); setCaptureIssue('');
    setCapture({ available: captureAvailable, active: false, enabled: false });
    // The verified response already contains the initial account snapshot.
    // A subsequent network failure must not strand the user on a consumed OTP.
    const { token: verifiedToken, ...snapshot } = result;
    setAccount(snapshot); setSubscriptionReceivedAt(Date.now());
    try { await refresh(); }
    catch (failure) { if (current(epoch)) setError(failure); }
    return snapshot;
  });

  const update = (path, body, label = 'save') => perform(label, async () => {
    const result = await request(path, { token: token.current, method: 'PATCH', body });
    await refresh(); return result;
  });

  const signOut = (deleteAccount = false) => perform('signOut', async () => {
    const previous = token.current;
    if (deleteAccount) await request('/v1/me', { token: previous, method: 'DELETE' });
    generation.current += 1; token.current = null;
    if (mounted.current) {
      setAccount(null); setReceipts([]); setCaptureIssue('');
      setCapture({ available: captureAvailable, active: false, enabled: false });
    }
    const cleanup = await Promise.allSettled([
      storeToken(null),
      nativeAction(generation.current, undefined, async () => {
        await setCapturePreferences({ enabled: false, voice: false }).catch(() => {});
        await clearCaptureSession();
      }),
    ]);
    if (!deleteAccount && previous) {
      await request('/v1/auth/logout', { token: previous, method: 'POST' }).catch(() => {});
    }
    if (cleanup.some((result) => result.status === 'rejected')) {
      throw new Error('Signed out, but device cleanup did not finish. Turn off Gebi notification access and try again.');
    }
    return true;
  });

  return {
    apiReady, config, account, receipts, capture, captureIssue, subscriptionReceivedAt,
    busy, loading, error, clearError: () => setError(null), perform, sendCode, verifyCode,
    refresh: () => perform('refresh', refresh),
    refreshPermissions: () => perform('permissions', async () => {
      const epoch = generation.current;
      const sequence = refreshSequence.current;
      await refreshDevice(account, token.current, epoch, sequence);
      const state = await getCaptureState();
      if (current(epoch, sequence)) { setCapture(state); return state; }
      return null;
    }),
    saveSettings: (body) => update('/v1/settings', body),
    saveBanks: (selectedBankIds) => update('/v1/preferences', { selectedBankIds }),
    finishOnboarding: () => update('/v1/preferences', { onboardingCompleted: true }, 'onboarding'),
    saveProfile: (name) => update('/v1/me', { name }),
    signOut,
    checkout: () => perform('checkout', () => request('/v1/billing/checkout', { token: token.current, method: 'POST', body: {} })),
    verifyPayment: (id) => perform('verifyPayment', async () => {
      const result = await request('/v1/billing/verify', { token: token.current, method: 'POST', body: { id } });
      await refresh(); return result;
    }),
    loadInvoices: () => perform('invoices', () => request('/v1/billing/history', { token: token.current })),
    loadSessions: () => perform('sessions', () => request('/v1/sessions', { token: token.current })),
    revokeSession: (id) => perform('revokeSession', () => request('/v1/sessions/' + encodeURIComponent(id), { token: token.current, method: 'DELETE' })),
  };
}
