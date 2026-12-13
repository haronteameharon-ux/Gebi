import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, AppState, KeyboardAvoidingView, Linking, Modal, Platform,
  Pressable, ScrollView, Share, StatusBar, StyleSheet, Switch, Text,
  TextInput, View, useWindowDimensions,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import { C, S } from '../theme';
import { useSaasService } from './useSaasService';
import { copy, languageOptions } from './saas-copy';
import {
  captureAvailable, requestNotificationAccess, requestOverlayAccess,
  clearDetectedPayments, requestAlertPermission,
} from '../messageCapture';
import { announce, testVoice, stopVoice, getVoiceState } from '../voice';
const { phoneNumber, formatMoney } = require('../domain.cjs');
const { historyView, subscriptionView, receiptCsv, announcementReadiness } = require('./saas-model.cjs');

const Glyph = ({ name, size = 22, color = C.green }) => <Ionicons name={name} size={size} color={color} />;
const Body = ({ children, muted = false, style }) => <Text style={[muted ? S.muted : S.body, style]}>{children}</Text>;
const Heading = ({ children, small = false }) => <Text style={small ? S.h2 : S.h1}>{children}</Text>;
function Button({ children, onPress, icon, secondary, disabled, busy, danger, compact }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled: !!disabled || !!busy }}
    disabled={disabled || busy} onPress={onPress}
    style={({ pressed }) => [S.button, compact && ui.compactButton, secondary && ui.secondary,
      danger && { backgroundColor: C.danger }, (disabled || busy) && { opacity: .48 }, pressed && { opacity: .8 }]}>
    {busy ? <ActivityIndicator color={secondary ? C.green : C.white} /> : icon && <Glyph name={icon} size={19} color={secondary ? C.green : C.white} />}
    <Text style={[S.buttonText, secondary && { color: C.green }, { flexShrink: 1, textAlign: 'center' }]}>{children}</Text>
  </Pressable>;
}
function TextButton({ children, onPress, disabled, color = C.green }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
    style={({ pressed }) => [{ minHeight: 44, justifyContent: 'center', paddingVertical: 8, opacity: disabled ? .45 : pressed ? .7 : 1 }]}>
    <Text style={[S.label, { color }]}>{children}</Text>
  </Pressable>;
}
function Card({ children, style, highlight = false }) {
  return <View style={[S.card, S.shadow, highlight && ui.spotlight, style]}>{children}</View>;
}
function Badge({ children, warn, white }) {
  return <View style={[S.pill, { alignSelf: 'flex-start', backgroundColor: white ? '#FFFFFF1C' : warn ? C.warnBg : C.mint }]}>
    <Text style={{ fontSize: 12, fontWeight: '700', color: white ? C.white : warn ? C.warn : C.green }}>{children}</Text>
  </View>;
}
function Note({ children, icon = 'information-circle-outline', warning = false }) {
  return <View style={[ui.notice, warning && { backgroundColor: C.warnBg }]}>
    <Glyph name={icon} size={20} color={warning ? C.warn : C.green} />
    <Body muted style={{ flex: 1, color: warning ? C.warn : C.muted }}>{children}</Body>
  </View>;
}
function Field({ label, error, ...props }) {
  return <View style={{ gap: 7 }}><Text style={S.label}>{label}</Text>
    <TextInput accessibilityLabel={label} placeholderTextColor="#8A9997" style={[S.input, error && { borderColor: C.danger }]} {...props} />
  </View>;
}
function Check({ value, onChange, children, disabled }) {
  return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: value, disabled: !!disabled }}
    disabled={disabled} onPress={() => onChange(!value)} style={[S.row, { alignItems: 'flex-start', minHeight: 48, paddingVertical: 8 }]}>
    <Glyph name={value ? 'checkbox' : 'square-outline'} color={value ? C.green : C.muted} size={25} />
    <Body muted style={{ flex: 1 }}>{children}</Body>
  </Pressable>;
}
function Toggle({ title, detail, icon, value, onChange, disabled }) {
  return <View style={[S.row, { paddingVertical: 10, minHeight: 62 }]}>
    {icon && <Glyph name={icon} />}
    <View style={{ flex: 1, gap: 4 }}><Text style={S.label}>{title}</Text>{detail && <Body muted>{detail}</Body>}</View>
    <Switch accessibilityLabel={title} value={!!value} disabled={disabled} onValueChange={onChange}
      trackColor={{ false: '#CBD5D0', true: '#80CBA8' }} thumbColor={value ? C.green : '#FFF'} />
  </View>;
}
function Language({ value, onChange }) {
  return <View style={[S.row, { flexWrap: 'wrap', gap: 7 }]}>
    {languageOptions.map((language) => <Pressable key={language.id} accessibilityRole="button"
      accessibilityState={{ selected: value === language.id }} onPress={() => onChange(language.id)}
      style={[ui.chip, value === language.id && ui.chipActive]}>
      <Text style={[S.label, { fontSize: 13 }, value === language.id && { color: C.white }]}>{language.label}</Text>
    </Pressable>)}
  </View>;
}
function Logo() {
  return <View style={[S.row, { gap: 9 }]}><View style={ui.logo}><Glyph name="radio" size={26} color="white" /></View>
    <Text style={{ fontSize: 28, fontWeight: '900', color: C.dark, letterSpacing: -1 }}>gebi<Text style={{ color: C.green }}>.</Text></Text>
  </View>;
}
function Sheet({ title, children, onClose, closeLabel }) {
  return <Modal visible transparent animationType="fade" onRequestClose={onClose}>
    <View style={ui.scrim}><Pressable accessibilityRole="button" accessibilityLabel={closeLabel} onPress={onClose} style={StyleSheet.absoluteFill} />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={ui.sheet}>
        <View style={[S.between, { padding: 20, borderBottomWidth: 1, borderColor: C.line }]}>
          <Heading small>{title}</Heading><Pressable accessibilityRole="button" accessibilityLabel={closeLabel} onPress={onClose} style={ui.iconButton}><Glyph name="close" /></Pressable>
        </View><ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 22, gap: 17 }}>{children}</ScrollView>
      </KeyboardAvoidingView>
    </View>
  </Modal>;
}
function Empty({ title, detail, icon = 'receipt-outline' }) {
  return <View style={S.empty}><View style={ui.emptyIcon}><Glyph name={icon} size={29} /></View>
    <Text style={[S.h2, { textAlign: 'center', fontSize: 18 }]}>{title}</Text><Body muted style={{ textAlign: 'center', maxWidth: 420 }}>{detail}</Body>
  </View>;
}
function LinkRow({ title, detail, icon, onPress, danger, disabled }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
    style={({ pressed }) => [S.row, { minHeight: 66, paddingVertical: 12, opacity: disabled ? .5 : pressed ? .7 : 1 }]}>
    <View style={[ui.rowIcon, danger && { backgroundColor: '#FCEAEC' }]}><Glyph name={icon} color={danger ? C.danger : C.green} size={21} /></View>
    <View style={{ flex: 1, gap: 3 }}><Text style={[S.label, danger && { color: C.danger }]}>{title}</Text>{detail && <Body muted>{detail}</Body>}</View>
    <Glyph name="chevron-forward" color={C.muted} size={18} />
  </Pressable>;
}
function money(amount, currency = 'ETB') { return currency + ' ' + formatMoney(amount); }
function dateLabel(value, language = 'en') {
  if (!value || !Number.isFinite(Date.parse(value))) return '—';
  return new Date(value).toLocaleDateString(language === 'en' ? 'en-GB' : language, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Addis_Ababa' });
}
function Receipt({ row, hide, onPress, t }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={(row.bankName || row.bank) + ', ' + (hide ? '' : money(row.amountMinor))}
    onPress={onPress} style={({ pressed }) => [S.row, { minHeight: 90, paddingVertical: 13, borderBottomWidth: 1, borderColor: C.line, opacity: pressed ? .7 : 1 }]}>
    <View style={ui.bankMark}><Text style={{ color: C.green, fontWeight: '800', fontSize: 13 }}>{(row.bankName || row.bank).slice(0, 3).toUpperCase()}</Text></View>
    <View style={{ flex: 1, gap: 3 }}><Text style={S.label}>{row.bankName || row.bank}</Text>
      <Body muted style={{ fontSize: 12 }}>{new Date(row.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Addis_Ababa' })}</Body>
      <Text style={{ fontSize: 11, color: C.muted }}>{t('detected')}</Text>
    </View><Text style={{ fontSize: 16, fontWeight: '800', color: C.green }}>{hide ? '••••' : '+ ' + formatMoney(row.amountMinor)}</Text>
    <Glyph name="chevron-forward" size={16} color={C.muted} />
  </Pressable>;
}
function BankChoices({ config, value, onChange, t, disabled, search = '' }) {
  const banks = (config?.banks || []).filter((bank) => bank.enabled && (bank.name + ' ' + bank.shortName).toLowerCase().includes(search.toLowerCase()));
  if (!banks.length) return <Note>{t('noBanks')}</Note>;
  return <View style={{ gap: 10 }}>{banks.map((bank) => {
    const selected = value.includes(bank.id);
    return <Pressable key={bank.id} accessibilityRole="checkbox" accessibilityState={{ checked: selected, disabled: disabled || !bank.configured }}
      disabled={disabled || !bank.configured} onPress={() => onChange(selected ? value.filter((id) => id !== bank.id) : [...value, bank.id])}
      style={[ui.bankChoice, selected && { borderColor: C.green, backgroundColor: '#F0FAF5' }, !bank.configured && { opacity: .6 }]}>
      <View style={ui.bankMark}><Text style={{ color: C.green, fontWeight: '800', fontSize: 12 }}>{bank.shortName || bank.name.slice(0, 3)}</Text></View>
      <View style={{ flex: 1, gap: 4 }}><Text style={S.label}>{bank.name}</Text><Body muted>{bank.configured ? t(selected ? 'selected' : 'available') : t('bankPending')}</Body></View>
      <Glyph name={selected ? 'checkmark-circle' : 'ellipse-outline'} color={selected ? C.green : C.muted} />
    </Pressable>;
  })}</View>;
}

function Gebi() {
  const service = useSaasService();
  const { width } = useWindowDimensions();
  const desktop = width >= 900;
  const [language, setLanguage] = useState('en');
  const [tab, setTab] = useState('home');
  const [sheet, setSheet] = useState(null);
  const [formName, setFormName] = useState('');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState(null);
  const [sentAt, setSentAt] = useState(0);
  const [accepted, setAccepted] = useState(false);
  const [validation, setValidation] = useState('');
  const [toast, setToast] = useState('');
  const [now, setNow] = useState(Date.now());
  const [lesson, setLesson] = useState(0);
  const [revisitLessons, setRevisitLessons] = useState(false);
  const [guide, setGuide] = useState(-1);
  const [bankSelection, setBankSelection] = useState([]);
  const [bankSearch, setBankSearch] = useState('');
  const [accessConsent, setAccessConsent] = useState(false);
  const [overlayConsent, setOverlayConsent] = useState(false);
  const [historyBank, setHistoryBank] = useState('all');
  const [historyDays, setHistoryDays] = useState(0);
  const [historySearch, setHistorySearch] = useState('');
  const [receipt, setReceipt] = useState(null);
  const [checkout, setCheckout] = useState(null);
  const [invoices, setInvoices] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [quietStart, setQuietStart] = useState('');
  const [quietEnd, setQuietEnd] = useState('');
  const [voiceState, setVoiceState] = useState(null);
  const account = service.account;
  const ownerRef = useRef(null);
  ownerRef.current = account?.profile?.id || null;
  const settings = account?.settings || {};
  const config = service.config;
  const plan = config?.plan;
  const price = plan ? money(plan.amountMinor, plan.currency) : '—';
  const t = (key, values) => copy(language, key, values);
  const subscription = subscriptionView(account?.subscription, service.subscriptionReceivedAt, now);
  const pending = !!service.busy;
  const onboarding = !!account && (!account.onboardingCompleted || revisitLessons);
  const trialCaption = subscription.status === 'trial'
    ? t('trialLeft', { days: subscription.daysLeft })
    : subscription.status === 'active' ? t('activeUntil', { date: dateLabel(subscription.paidUntil, language) }) : t('trialEnded');
  const today = useMemo(() => historyView(service.receipts, { days: 1, now }), [service.receipts, Math.floor(now / 60_000)]);
  const filtered = useMemo(() => historyView(service.receipts, {
    days: historyDays, bank: historyBank, search: historySearch, now,
  }), [service.receipts, historyDays, historyBank, historySearch, Math.floor(now / 60_000)]);
  const monitoringReady = captureAvailable && service.capture.active && subscription.accessAllowed && settings.enabled !== false;
  const configuredCount = (config?.banks || []).filter((bank) => bank.enabled && bank.configured).length;
  const announcementIssues = announcementReadiness({ native: captureAvailable, config, capture: service.capture, settings, subscription });
  const navigation = [
    { id: 'home', icon: 'grid-outline' }, { id: 'history', icon: 'receipt-outline' },
    { id: 'banks', icon: 'business-outline' }, { id: 'settings', icon: 'settings-outline' },
  ];

  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => { clearInterval(timer); stopVoice(); }; }, []);
  useEffect(() => { if (settings.language) setLanguage(settings.language); }, [settings.language]);
  useEffect(() => { setBankSelection(account?.selectedBankIds || []); }, [JSON.stringify(account?.selectedBankIds || [])]);
  useEffect(() => { setQuietStart(settings.quietStart || '22:00'); setQuietEnd(settings.quietEnd || '06:00'); }, [settings.quietStart, settings.quietEnd]);
  useEffect(() => {
    void stopVoice();
    setInvoices([]); setSessions([]); setReceipt(null); setCheckout(null); setSheet(null);
    setAccessConsent(false); setOverlayConsent(false); setVoiceState(null);
    setHistorySearch(''); setHistoryBank('all'); setBankSearch(''); setToast('');
    if (!account) { setChallenge(null); setCode(''); setFormName(''); setPhone(''); setAccepted(false); setGuide(-1); setRevisitLessons(false); }
  }, [account?.profile?.id]);
  useEffect(() => {
    if (tab === 'settings' && account) void getVoiceState(settings).then(setVoiceState);
  }, [tab, settings.voiceLanguage, account?.profile?.id]);
  useEffect(() => {
    if (guide >= 0 && guide < navigation.length) setTab(navigation[guide].id);
  }, [guide]);
  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(''), 7000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    if (!account || !checkout || checkout.status === 'paid') return undefined;
    const handler = AppState.addEventListener('change', (state) => {
      if (state === 'active' && !service.busy) void checkPayment(checkout.id);
    });
    return () => handler.remove();
  }, [account?.profile?.id, checkout?.id, checkout?.status, service.busy]);

  function dismissSheet() { setSheet(null); setValidation(''); }
  function showError(failure) { setToast(failure?.message || t('offline')); }
  async function openUrl(url) {
    if (!url) return;
    try {
      const parsed = new URL(url);
      if (!['https:', 'mailto:', 'tel:'].includes(parsed.protocol)) throw new Error(t('serviceUnavailable'));
      await Linking.openURL(url);
    } catch (failure) { showError(failure); }
  }
  async function sendCode() {
    setValidation('');
    if (!formName.trim() || formName.trim().length > 60) return setValidation(t('nameRequired'));
    if (!phoneNumber(phone)) return setValidation(t('phoneInvalid'));
    if (!accepted) return setValidation(t('termsRequired'));
    const result = await service.sendCode(formName, phoneNumber(phone));
    if (result) { setChallenge(result); setSentAt(Date.now()); setCode(''); }
  }
  async function verify() {
    setValidation('');
    const digits = config?.otpDigits || 6;
    if (!new RegExp('^[0-9]{' + digits + '}$').test(code)) return setValidation(t('codeInvalid', { digits }));
    const result = await service.verifyCode(challenge.challenge, code);
    if (result) { setChallenge(null); setCode(''); setLesson(0); setTab('home'); }
  }
  async function saveBanks() {
    const result = await service.saveBanks(bankSelection);
    if (result) setToast(t('done'));
    return result;
  }
  async function permission(kind) {
    try {
      await (kind === 'overlay' ? requestOverlayAccess() : requestNotificationAccess());
      await service.refreshPermissions();
    } catch (failure) { showError(failure); }
  }
  async function nextLesson() {
    if (lesson === 1) {
      const result = await service.saveBanks(bankSelection);
      if (!result) return;
    }
    if (lesson < 4) { setLesson(lesson + 1); return; }
    const result = await service.finishOnboarding();
    if (result) { setRevisitLessons(false); setGuide(0); setTab('home'); }
  }
  async function openBilling() {
    const owner = ownerRef.current;
    setInvoices([]);
    setSheet('billing');
    const result = await service.loadInvoices();
    if (result && ownerRef.current === owner) {
      const rows = result.checkouts || [];
      setInvoices(rows);
      const unfinished = rows.find((row) => row.status === 'pending' && row.checkoutUrl);
      if (!checkout && unfinished) setCheckout(unfinished);
    }
  }
  async function startCheckout() {
    const owner = ownerRef.current;
    const result = await service.checkout();
    if (result && ownerRef.current === owner) { setCheckout(result); await openUrl(result.checkoutUrl); }
  }
  async function checkPayment(id) {
    const owner = ownerRef.current;
    const result = await service.verifyPayment(id);
    if (!result || ownerRef.current !== owner) return;
    const paid = result.status === 'paid' || result.status === 'success' || result.status === 'SUCCESS';
    setToast(t(paid ? 'paymentSuccess' : result.status === 'closed' ? 'paymentClosed' : 'paymentPending'));
    setCheckout((current) => current ? { ...current, status: paid ? 'paid' : result.status } : null);
    const history = await service.loadInvoices();
    if (history && ownerRef.current === owner) setInvoices(history.checkouts || []);
  }
  async function exportHistory() {
    const csv = receiptCsv(filtered.rows);
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a'); link.href = url; link.download = 'Gebi-detected-payments.csv'; link.click(); URL.revokeObjectURL(url);
    } else {
      try { await Share.share({ title: 'Gebi detected payments', message: csv }); } catch (failure) { showError(failure); }
    }
  }
  function languageChange(value) {
    if (account) void service.saveSettings({ language: value }); else setLanguage(value);
  }
  function renderPermissionCards() {
    return <View style={{ gap: 16 }}>
      {announcementIssues.map((key) => <Note key={key} warning>{t(key)}</Note>)}
      {captureAvailable && <Note>{t('dailyRefresh')}{service.capture.configExpiresAt ? ' ' + t('monitoringUntil', { date: new Date(service.capture.configExpiresAt).toLocaleString() }) : ''}</Note>}
      <Card>
        <View style={S.between}><Heading small>{t('enableAccess')}</Heading><Glyph name={service.capture.notificationAccess ? 'checkmark-circle' : 'notifications-outline'} /></View>
        <Body>{t('accessDetail')}</Body>
        <Badge warn={!service.capture.notificationAccess}>{t(service.capture.notificationAccess ? 'accessGranted' : 'accessOff')}</Badge>
        <Check value={accessConsent} onChange={setAccessConsent}>{t('accessConsent')}</Check>
        <Button icon="notifications-outline" disabled={!captureAvailable || !accessConsent} onPress={() => permission('notification')}>{t('openAccess')}</Button>
        <View style={S.line} />
        <Text style={S.label}>Gebi alerts</Text>
        <Body muted>Allow Gebi to notify you if Android requires a tap before speaking an incoming payment.</Body>
        <Badge warn={!service.capture.alertPermission}>{service.capture.alertPermission ? 'Gebi alerts allowed' : 'Gebi alerts are off'}</Badge>
        <Button secondary icon="notifications-circle-outline" disabled={!captureAvailable} onPress={async () => {
          try { await requestAlertPermission(); await service.refreshPermissions(); } catch (failure) { showError(failure); }
        }}>Allow Gebi alerts</Button>
      </Card>
      <Card>
        <Heading small>{t('floatingAlerts')}</Heading><Body>{t('overlayDetail')}</Body>
        <Check value={overlayConsent} onChange={setOverlayConsent}>{t('overlayConsent')}</Check>
        <Button secondary icon="layers-outline" disabled={!captureAvailable || !overlayConsent} onPress={() => permission('overlay')}>{t('openOverlay')}</Button>
        <Toggle title={t('floatingAlerts')} value={settings.overlay} disabled={pending || !service.capture.overlayGranted}
          onChange={(overlay) => service.saveSettings({ overlay })} />
      </Card>
      <Button secondary icon="refresh-outline" busy={service.busy === 'permissions'} onPress={service.refreshPermissions}>{t('refreshPermissions')}</Button>
    </View>;
  }

  const failureText = service.error
    ? service.error.status === 401 ? (challenge ? 'The verification code is invalid or has expired.' : 'Please sign in again.')
      : service.error.status === 429 ? 'Please wait before trying again. ' + (service.error.retryAfter ? service.error.retryAfter + ' seconds remaining.' : '')
      : service.error.status === 503 ? t('serviceUnavailableDetail')
      : service.error.code === 'NETWORK_ERROR' || service.error.code === 'REQUEST_TIMEOUT' ? t('offline')
      : service.error.message : '';

  function authScreen() {
    return <View style={[ui.authLayout, desktop && { flexDirection: 'row', gap: 65 }]}>
      <View style={[ui.authIntro, desktop && { flex: 1 }]}><Badge>ገቢ · YOUR MONEY, HEARD</Badge>
        <Text style={[ui.authTitle, !desktop && { fontSize: 36 }]}>{t('welcome')}</Text>
        <Body muted style={{ fontSize: 18, lineHeight: 29 }}>{t('welcomeDetail')}</Body>
        <View style={ui.authIllustration}>
          <View style={ui.soundMark}><Glyph name="volume-high-outline" color={C.white} size={44} /></View>
          <View style={{ gap: 12, flex: 1 }}><View style={{ backgroundColor: '#CDE8DA', width: '85%', height: 9, borderRadius: 10 }} />
            <View style={{ backgroundColor: '#E4F0E9', width: '62%', height: 9, borderRadius: 10 }} />
            <Text style={{ color: C.green, fontSize: 12, fontWeight: '700' }}>{(config?.banks || []).filter((bank) => bank.enabled).map((bank) => bank.shortName || bank.name).join(' · ') || 'PAYMENT ANNOUNCEMENTS'}</Text>
          </View>
        </View>
        <View style={[S.row, { alignItems: 'flex-start' }]}><Glyph name="shield-checkmark-outline" /><Body muted style={{ flex: 1 }}>{t('noBankLogin')}</Body></View>
        {plan && <View style={{ gap: 6 }}><Text style={[S.h2, { color: C.green }]}>{t('freeTrial', { days: plan.trialDays })}</Text>
          <Body muted>{t('perMonth', { price })}</Body><Body muted>{t('noAutoCharge')}</Body></View>}
      </View>
      <Card style={[{ width: '100%', maxWidth: 440, padding: desktop ? 30 : 22 }, desktop && { alignSelf: 'flex-start' }]}>
        {service.loading ? <View style={S.empty}><ActivityIndicator color={C.green} size="large" /><Body>{t('busy')}</Body></View>
          : !service.apiReady || !config ? <><Glyph name="cloud-offline-outline" size={36} /><Heading small>{t('serviceUnavailable')}</Heading>
            <Body muted>{t(service.apiReady ? 'offline' : 'monitoringApiMissing')}</Body><Button onPress={service.refresh} busy={pending} icon="refresh-outline">{t('retry')}</Button></>
          : challenge ? <>
            <View style={ui.rowIcon}><Glyph name="chatbubble-ellipses-outline" size={25} /></View>
            <Heading small>{t('checkPhone')}</Heading>
            <Body muted>{t('codeSent', { digits: config.otpDigits, phone: phoneNumber(phone) })}</Body>
            <Field label={t('code')} value={code} onChangeText={(value) => setCode(value.replace(/\D/g, '').slice(0, config.otpDigits))}
              keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" maxLength={config.otpDigits}
              onSubmitEditing={verify} autoFocus />
            {now - sentAt >= (challenge.expiresIn || 300) * 1000 && <Note warning>{t('codeExpired')}</Note>}
            <Button onPress={verify} busy={service.busy === 'verifyCode'} disabled={pending || code.length !== config.otpDigits} icon="checkmark-circle-outline">{t('verify')}</Button>
            <TextButton disabled={pending || now - sentAt < 60_000} onPress={sendCode}>
              {now - sentAt < 60_000 ? t('resendWait', { seconds: Math.max(0, Math.ceil((60_000 - now + sentAt) / 1000)) }) : t('resend')}
            </TextButton>
            <TextButton disabled={pending} onPress={() => { setChallenge(null); setCode(''); service.clearError(); }}>{t('changePhone')}</TextButton>
          </> : <>
            <Heading small>{t('signIn')}</Heading><Body muted>{t('noBankLogin')}</Body>
            <Field label={t('name')} value={formName} onChangeText={setFormName} autoComplete="name" maxLength={60} placeholder="Your full name" />
            <Field label={t('phone')} value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel" maxLength={24} placeholder="+251 9…" onSubmitEditing={sendCode} />
            <Body muted>{t('signupPrivacy')}</Body>
            <Check value={accepted} onChange={setAccepted}>{t('termsAgreement')}</Check>
            <View style={[S.row, { flexWrap: 'wrap' }]}>
              {config.support?.termsUrl && <TextButton onPress={() => openUrl(config.support.termsUrl)}>{t('terms')}</TextButton>}
              {config.support?.privacyUrl && <TextButton onPress={() => openUrl(config.support.privacyUrl)}>{t('privacy')}</TextButton>}
            </View>
            {config.auth?.configured === false && <Note warning>{t('monitoringOtpMissing')}</Note>}
            {config.messageDetection?.configured === false && <Note warning>{t('monitoringServiceMissing')}</Note>}
            <Button icon="arrow-forward" onPress={sendCode} disabled={pending || !accepted || config.auth?.configured === false} busy={service.busy === 'sendCode'}>{t('sendCode')}</Button>
          </>}
        {validation ? <Text accessibilityRole="alert" style={S.error}>{validation}</Text> : null}
        {failureText ? <Text accessibilityRole="alert" style={S.error}>{failureText}</Text> : null}
        <View style={S.line} /><Language value={language} onChange={languageChange} />
      </Card>
    </View>;
  }

  function onboardingScreen() {
    const icons = ['volume-high-outline', 'business-outline', 'notifications-outline', 'layers-outline', 'checkmark-circle-outline'];
    const titles = ['setup', 'selectBanks', 'enableAccess', 'floatingAlerts', 'readyTitle'];
    return <View style={{ width: '100%', maxWidth: 660, alignSelf: 'center', gap: 20, paddingVertical: 18 }}>
      <View style={S.between}><Badge>{t('lesson')} {lesson + 1}/5</Badge><TextButton disabled={pending} onPress={async () => {
        const result = await service.finishOnboarding(); if (result) { setRevisitLessons(false); setGuide(-1); }
      }}>{t('skip')}</TextButton></View>
      <View style={[S.row, { gap: 6 }]}>{icons.map((_, i) => <View key={i} style={{ height: 5, borderRadius: 10, flex: 1, backgroundColor: i <= lesson ? C.green : C.line }} />)}</View>
      <Card highlight>
        <View style={ui.lessonIcon}><Glyph name={icons[lesson]} size={36} /></View>
        <Heading>{t(titles[lesson])}</Heading>
        {lesson === 0 && <><Body>{t('lessonIntro')}</Body><Note icon="lock-closed-outline">{t('lessonPrivacy')}</Note>
          <View style={ui.lessonFlow}>{['chatbubble-outline', 'filter-outline', 'volume-high-outline'].map((name, i) => <View key={name} style={{ flex: 1, alignItems: 'center', gap: 10 }}><Glyph name={name} size={30} /><Body muted>{['1. Message', '2. Match', '3. Announce'][i]}</Body></View>)}</View></>}
        {lesson === 1 && <><Body>{t('selectBanksDetail')}</Body><BankChoices config={config} value={bankSelection} onChange={setBankSelection} t={t} disabled={pending} />
          <Note>{t('noBankLogin')}</Note></>}
        {lesson === 2 && <><Body>{t('accessDetail')}</Body>
          {!captureAvailable ? <Note>{t('browserLimit')}</Note> : <>
            <Badge warn={!service.capture.notificationAccess}>{t(service.capture.notificationAccess ? 'accessGranted' : 'accessOff')}</Badge>
            <Check value={accessConsent} onChange={setAccessConsent}>{t('accessConsent')}</Check>
            <Button disabled={!accessConsent} icon="notifications-outline" onPress={() => permission('notification')}>{t('openAccess')}</Button>
            <TextButton onPress={service.refreshPermissions}>{t('refreshPermissions')}</TextButton>
            <Button secondary icon="notifications-circle-outline" onPress={async () => {
              try { await requestAlertPermission(); await service.refreshPermissions(); } catch (failure) { showError(failure); }
            }}>Allow Gebi alerts</Button>
          </>}</>}
        {lesson === 3 && <><Badge>{t('optional')}</Badge><Body>{t('overlayDetail')}</Body>
          {captureAvailable ? <><Check value={overlayConsent} onChange={setOverlayConsent}>{t('overlayConsent')}</Check>
            <Button disabled={!overlayConsent} icon="layers-outline" onPress={() => permission('overlay')}>{t('openOverlay')}</Button>
            <TextButton onPress={service.refreshPermissions}>{t('refreshPermissions')}</TextButton>
            <Toggle title={t('floatingAlerts')} value={settings.overlay} disabled={pending || !service.capture.overlayGranted} onChange={(overlay) => service.saveSettings({ overlay })} />
          </> : <Note>{t('browserLimit')}</Note>}</>}
        {lesson === 4 && <><Body>{t('readyDetail')}</Body><Note icon="shield-checkmark-outline">{t('lessonPrivacy')}</Note>
          <Badge warn={!monitoringReady}>{t(monitoringReady ? 'ready' : 'actionNeeded')}</Badge>
          {!captureAvailable && <Body muted>{t('browserLimit')}</Body>}
          {configuredCount === 0 && <Body muted>{t('noBanks')}</Body>}</>}
        <View style={[S.row, { marginTop: 10 }]}>
          {lesson > 0 && <Button secondary onPress={() => setLesson(lesson - 1)} disabled={pending} icon="arrow-back">{t('back')}</Button>}
          <View style={{ flex: 1 }}><Button onPress={nextLesson} busy={pending} icon="arrow-forward">{t(lesson === 4 ? 'finishSetup' : 'continue')}</Button></View>
        </View>
      </Card>{failureText ? <Text style={S.error} accessibilityRole="alert">{failureText}</Text> : null}
    </View>;
  }

  function homeScreen() {
    return <View style={{ gap: 22 }}>
      <View style={S.between}><View style={{ gap: 5 }}><Text style={S.eyebrow}>{t('greeting', { name: account.profile.name || account.profile.phone })}</Text><Heading>{t('home')}</Heading></View>
        <Pressable accessibilityRole="button" accessibilityLabel={t('refresh')} onPress={service.refresh} disabled={pending} style={ui.iconButton}><Glyph name="refresh-outline" /></Pressable></View>
      <View style={[ui.statusBar, monitoringReady ? { backgroundColor: C.mint } : { backgroundColor: C.warnBg }]}>
        <Glyph name={monitoringReady ? 'radio-outline' : 'information-circle-outline'} color={monitoringReady ? C.green : C.warn} />
        <View style={{ flex: 1, gap: 3 }}><Text style={[S.label, { color: monitoringReady ? C.green : C.warn }]}>{t(monitoringReady ? 'listening' : settings.enabled === false ? 'paused' : 'actionNeeded')}</Text>
          <Body muted>{announcementIssues.length ? t(announcementIssues[0]) : t('voiceDetail')}</Body></View>
        <TextButton onPress={() => setSheet('permissions')}>{t('setup')}</TextButton>
      </View>
      {captureAvailable && <Note>{t('dailyRefresh')}{service.capture.configExpiresAt ? ' ' + t('monitoringUntil', { date: new Date(service.capture.configExpiresAt).toLocaleString() }) : ''}</Note>}
      <View style={[S.hero, guide === 0 && ui.spotlight, { gap: 16, padding: desktop ? 30 : 24 }]}>
        <View style={S.between}><Text style={{ color: '#B8D8C9', fontSize: 14 }}>{t('incomingToday')}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={t('hideAmounts')} disabled={pending}
            onPress={() => service.saveSettings({ hideAmount: !settings.hideAmount })} style={ui.iconButton}><Glyph name={settings.hideAmount ? 'eye-off-outline' : 'eye-outline'} color="white" /></Pressable></View>
        <Text style={{ fontSize: desktop ? 49 : 38, lineHeight: desktop ? 58 : 48, fontWeight: '800', color: 'white', letterSpacing: -1 }}>
          {settings.hideAmount ? '••••••' : formatMoney(today.amountMinor)} <Text style={{ fontSize: 18, color: '#A4C7B7' }}>ETB</Text>
        </Text>
        <View style={S.between}><Badge white>{today.count} {t('messages')}</Badge><Text style={{ color: '#B8D8C9', fontSize: 12 }}>Africa/Addis_Ababa</Text></View>
      </View>
      <Pressable accessibilityRole="button" onPress={openBilling} style={[ui.subscriptionCard, !subscription.accessAllowed && { borderColor: '#E5AF58' }]}>
        <Glyph name={subscription.accessAllowed ? 'gift-outline' : 'time-outline'} /><View style={{ flex: 1, gap: 5 }}>
          <Text style={S.label}>{trialCaption}</Text><Body muted>{price} / {plan?.interval || 'month'}</Body></View><Glyph name="chevron-forward" size={18} />
      </Pressable>
      <Card><View style={S.between}><Heading small>{t('recent')}</Heading><TextButton onPress={() => setTab('history')}>{t('viewAll')}</TextButton></View>
        {service.receipts.length ? historyView(service.receipts).rows.slice(0, 5).map((row) => <Receipt key={row.id} row={row} t={t} hide={settings.hideAmount}
          onPress={() => { setReceipt(row); setSheet('receipt'); }} />) : <Empty title={t('noPayments')} detail={t('noPaymentsDetail')} />}
      </Card><Note>{t('detectionNote')}</Note>
    </View>;
  }

  function historyScreen() {
    return <View style={{ gap: 20 }}><View style={S.between}><Heading>{t('history')}</Heading><Button compact secondary icon="download-outline" disabled={!filtered.count} onPress={exportHistory}>{t('export')}</Button></View>
      <Note icon="phone-portrait-outline">{t('localHistory')}</Note>
      <Card highlight={guide === 1}><Field label={t('search')} value={historySearch} onChangeText={setHistorySearch} placeholder={t('search')} />
        <View style={[S.row, { flexWrap: 'wrap', gap: 7 }]}>{[[0, 'allTime'], [1, 'today'], [7, 'week'], [30, 'month']].map(([days, label]) =>
          <Pressable key={days} accessibilityRole="button" accessibilityState={{ selected: days === historyDays }} onPress={() => setHistoryDays(days)}
            style={[ui.chip, days === historyDays && ui.chipActive]}><Text style={[S.label, days === historyDays && { color: 'white' }]}>{t(label)}</Text></Pressable>)}</View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 7 }}>
          {[{ id: 'all', name: t('allBanks') }, ...(config?.banks || [])].map((bank) => <Pressable key={bank.id} accessibilityRole="button" onPress={() => setHistoryBank(bank.id)}
            accessibilityState={{ selected: historyBank === bank.id }} style={[ui.chip, historyBank === bank.id && ui.chipActive]}><Text style={[S.label, { fontSize: 13 }, historyBank === bank.id && { color: 'white' }]}>{bank.shortName || bank.name}</Text></Pressable>)}
        </ScrollView>
        <View style={S.line} /><View style={S.between}><Body muted>{filtered.count} {t('messages')}</Body><Text style={S.h2}>{settings.hideAmount ? '••••' : money(filtered.amountMinor)}</Text></View>
        {filtered.rows.length ? filtered.rows.map((row) => <Receipt key={row.id} row={row} t={t} hide={settings.hideAmount} onPress={() => { setReceipt(row); setSheet('receipt'); }} />)
          : <Empty title={t(service.receipts.length ? 'noMatches' : 'noPayments')} detail={t('noPaymentsDetail')} />}
      </Card>
    </View>;
  }

  function banksScreen() {
    return <View style={{ gap: 20 }}><Heading>{t('banks')}</Heading><Body muted>{t('selectBanksDetail')}</Body>
      <Card highlight={guide === 2}><Field label={t('search')} value={bankSearch} onChangeText={setBankSearch} />
        <BankChoices config={config} value={bankSelection} onChange={setBankSelection} search={bankSearch} disabled={pending} t={t} />
        <Button icon="checkmark-outline" onPress={saveBanks} busy={pending}>{t('save')}</Button>
      </Card><Note icon="shield-checkmark-outline">{t('noBankLogin')}</Note>
      <Note>{t('helpNoMessageDetail')}</Note>
    </View>;
  }

  function settingsScreen() {
    return <View style={{ gap: 20 }}><Heading>{t('settings')}</Heading><Body muted>{t('settingsDescription')}</Body>
      <Card highlight={guide === 3}>
        <Heading small>{t('voice')}</Heading>
        <Toggle title={t('voice')} detail={t('voiceDetail')} icon="volume-high-outline" value={settings.voice} disabled={pending}
          onChange={(voice) => service.saveSettings({ voice })} />
        <Text style={S.label}>{t('voiceLanguage')}</Text>
        <Language value={settings.voiceLanguage || 'en'} onChange={(voiceLanguage) => service.saveSettings({ voiceLanguage })} />
        {voiceState?.available === false && <Note warning>{t('voiceMissing')}</Note>}
        <View style={[S.row, { flexWrap: 'wrap' }]}>
          <Button secondary icon="play-outline" onPress={() => {
            const acceptedTest = testVoice(settings, showError); if (acceptedTest) setToast(t('voiceTesting'));
          }}>{t('testVoice')}</Button><Button secondary icon="stop-outline" onPress={stopVoice}>{t('stopVoice')}</Button>
        </View>
        <View style={S.line} />
        <Toggle title={t('hideAmounts')} detail={t('hideDetail')} value={settings.hideAmount} icon="eye-off-outline" disabled={pending}
          onChange={(hideAmount) => service.saveSettings({ hideAmount })} />
        <Toggle title={t('quietHours')} detail={t('quietDetail')} value={settings.quiet} icon="moon-outline" disabled={pending}
          onChange={(quiet) => service.saveSettings({ quiet })} />
        {settings.quiet && <><View style={S.row}><View style={{ flex: 1 }}><Field label={t('startTime')} value={quietStart} onChangeText={setQuietStart} maxLength={5} /></View>
          <View style={{ flex: 1 }}><Field label={t('endTime')} value={quietEnd} onChangeText={setQuietEnd} maxLength={5} /></View></View>
          <Button secondary onPress={() => {
            if (![quietStart, quietEnd].every((time) => /^([01]\d|2[0-3]):[0-5]\d$/.test(time))) { setToast(t('invalidTime')); return; }
            void service.saveSettings({ quietStart, quietEnd });
          }} disabled={pending}>{t('save')}</Button></>}
        <Text style={S.label}>{t('interfaceLanguage')}</Text><Language value={language} onChange={languageChange} />
      </Card>
      <Card>
        <LinkRow icon="person-outline" title={t('account')} detail={account.profile.name + ' · ' + account.profile.phone} onPress={() => { setFormName(account.profile.name); setSheet('profile'); }} />
        <View style={S.line} /><LinkRow icon="gift-outline" title={t('subscription')} detail={trialCaption} onPress={openBilling} />
        <View style={S.line} /><LinkRow icon="notifications-outline" title={t('permissions')} detail={t('permissionsDetail')} onPress={() => setSheet('permissions')} />
        <Toggle title={t(settings.enabled === false ? 'resume' : 'pause')} value={settings.enabled === false} icon="pause-circle-outline" disabled={pending}
          onChange={(paused) => service.saveSettings({ enabled: !paused })} />
      </Card>
      <Card>
        <LinkRow icon="help-circle-outline" title={t('help')} onPress={() => setSheet('help')} />
        <View style={S.line} /><LinkRow icon="phone-portrait-outline" title={t('sessions')} onPress={async () => {
          const owner = ownerRef.current; setSessions([]); setSheet('sessions');
          const result = await service.loadSessions(); if (result && ownerRef.current === owner) setSessions(result.sessions || []);
        }} />
        <View style={S.line} /><LinkRow icon="trash-outline" title={t('clearHistory')} disabled={!captureAvailable || !service.receipts.length} onPress={() => setSheet('clearHistory')} />
        <View style={S.line} /><LinkRow icon="log-out-outline" title={t('signOut')} onPress={() => setSheet('signOut')} />
        <View style={S.line} /><LinkRow icon="close-circle-outline" title={t('deleteAccount')} danger onPress={() => setSheet('delete')} />
      </Card>
    </View>;
  }

  const nav = <View style={[desktop ? ui.sideNav : S.nav]}>{navigation.map((item, i) =>
    <Pressable key={item.id} accessibilityRole="button" accessibilityState={{ selected: tab === item.id }}
      onPress={() => { setTab(item.id); if (guide >= 0 && guide !== i) setGuide(-1); }}
      style={[desktop ? ui.sideNavItem : S.navItem, tab === item.id && (desktop ? ui.navSelected : { backgroundColor: '#EEF8F3', borderRadius: 14 }),
        guide === i && { borderWidth: 2, borderColor: '#D8A13B', borderRadius: 14 }]}>
      <Glyph name={item.icon} color={tab === item.id ? C.green : C.muted} /><Text style={{ color: tab === item.id ? C.green : C.muted, fontSize: desktop ? 15 : 11, fontWeight: tab === item.id ? '800' : '500' }}>{t(item.id)}</Text>
    </Pressable>)}</View>;

  return <SafeAreaView style={S.screen}><StatusBar barStyle="dark-content" backgroundColor={C.paper} />
    <View style={ui.header}><Logo />{account ? <Pressable accessibilityRole="button" accessibilityLabel={t('subscription')} onPress={openBilling} style={ui.planPill}>
      <Glyph name={subscription.accessAllowed ? 'sparkles-outline' : 'time-outline'} size={16} /><Text style={{ color: C.green, fontWeight: '700', fontSize: 12 }}>{subscription.status === 'trial' ? t('freeTrial', { days: plan?.trialDays || 0 }) : t('subscription')}</Text>
    </Pressable> : <Text style={[S.muted, { fontSize: 12 }]}>Made for everyday business</Text>}</View>
    {!account ? <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={ui.publicScroll}>{authScreen()}</ScrollView>
      : onboarding ? <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 22 }}>{onboardingScreen()}</ScrollView>
      : <View style={{ flex: 1, flexDirection: desktop ? 'row' : 'column' }}>
        {desktop && nav}
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[ui.mainScroll, { maxWidth: 1030 }]}>
          {guide >= 0 && <View style={ui.coach}>
            <View style={S.row}><Glyph name="bulb-outline" color={C.warn} /><Text style={[S.label, { flex: 1 }]}>{t('highlight')}</Text><Text>{guide + 1}/4</Text></View>
            <Body>{t(['coachHome', 'coachHistory', 'coachBanks', 'coachSettings'][guide])}</Body>
            <View style={S.between}><TextButton onPress={() => setGuide(-1)}>{t('close')}</TextButton><Button compact onPress={() => setGuide(guide === 3 ? -1 : guide + 1)}>{t(guide === 3 ? 'done' : 'continue')}</Button></View>
          </View>}
          {tab === 'home' ? homeScreen() : tab === 'history' ? historyScreen() : tab === 'banks' ? banksScreen() : settingsScreen()}
          {failureText && <View accessibilityRole="alert"><Note warning>{failureText}</Note><TextButton onPress={service.clearError}>{t('close')}</TextButton></View>}
        </ScrollView>{!desktop && nav}
      </View>}
    {!!toast && <Pressable accessibilityRole="alert" onPress={() => setToast('')} style={ui.toast}><Text style={{ color: C.white, flex: 1, lineHeight: 21 }}>{toast}</Text><Glyph name="close" size={18} color="white" /></Pressable>}
    {sheet && <Sheet title={t({ billing: 'subscription', permissions: 'permissions', profile: 'account', receipt: 'detected', help: 'help', sessions: 'sessions', signOut: 'signOut', delete: 'deleteAccount', clearHistory: 'clearHistory' }[sheet] || 'settings')}
      onClose={dismissSheet} closeLabel={t('close')}>
      {sheet === 'permissions' && renderPermissionCards()}
      {sheet === 'profile' && <><Body muted>{account?.profile.phone}</Body><Field label={t('name')} value={formName} onChangeText={setFormName} maxLength={60} />
        <Button disabled={!formName.trim()} busy={pending} onPress={async () => { if (await service.saveProfile(formName.trim())) dismissSheet(); }}>{t('save')}</Button></>}
      {sheet === 'receipt' && receipt && <>
        <Text style={{ fontSize: 34, color: C.green, fontWeight: '800' }}>{settings.hideAmount ? '••••' : money(receipt.amountMinor)}</Text>
        <Badge warn>{t('detected')}</Badge><Text style={S.h2}>{receipt.bankName || receipt.bank}</Text>
        <Text style={S.label}>{t('reference')}</Text><Body>{receipt.reference || '—'}</Body>
        <Text style={S.label}>{t('receivedAt')}</Text><Body>{new Date(receipt.at).toLocaleString(language, { timeZone: 'Africa/Addis_Ababa' })}</Body>
        <Text style={S.label}>{t('announcement')}</Text><Body>{receipt.announcementStatus || 'Recorded'}</Body>
        <Button secondary icon="volume-high-outline" onPress={() => { if (!announce(receipt, settings, showError, { manual: true })) setToast(t('voiceMissing')); }}>{t('replay')}</Button>
        <Note>{t('detectionNote')}</Note>
      </>}
      {sheet === 'billing' && <>
        <Badge warn={!subscription.accessAllowed}>{trialCaption}</Badge><Text style={{ fontSize: 38, fontWeight: '800', color: C.green }}>{price}<Text style={{ fontSize: 16 }}> / {plan?.interval || 'month'}</Text></Text>
        <Body>{t('freeTrial', { days: plan?.trialDays || 0 })}</Body><Body muted>{t('trialInfo')}</Body><Note>{t('noAutoCharge')}</Note>
        {config?.billing?.configured && config?.messageDetection?.configured && (account?.selectedBankIds || []).some((id) => config.banks.some((bank) => bank.id === id && bank.enabled && bank.configured)) ? <>
          <Button icon="wallet-outline" busy={service.busy === 'checkout'} disabled={pending} onPress={startCheckout}>{t('pay', { price })}</Button>
          {checkout?.status === 'pending' && <><Button secondary icon="open-outline" onPress={() => openUrl(checkout.checkoutUrl)}>{t('continuePayment')}</Button>
            <Button secondary icon="refresh-outline" busy={service.busy === 'verifyPayment'} disabled={pending} onPress={() => checkPayment(checkout.id)}>{t('verifyPayment')}</Button></>}
        </> : <Note warning>{t('billingUnavailable')}</Note>}
        <Heading small>{t('billingHistory')}</Heading>
        {!invoices.length ? <Body muted>{t('noInvoices')}</Body> : invoices.map((invoice) => <View key={invoice.id} style={[S.between, { paddingVertical: 12, borderBottomWidth: 1, borderColor: C.line }]}>
          <View style={{ gap: 3 }}><Text style={S.label}>{money(invoice.amountMinor, invoice.currency || 'ETB')}</Text><Body muted>{dateLabel(invoice.createdAt, language)}</Body><Body muted>{invoice.status}</Body></View>
          {['creating', 'pending'].includes(invoice.status) && <TextButton onPress={() => checkPayment(invoice.id)} disabled={pending}>{t('verifyPayment')}</TextButton>}
        </View>)}
      </>}
      {sheet === 'sessions' && (sessions.length ? sessions.map((session) => <View key={session.id} style={[S.row, { borderBottomWidth: 1, borderColor: C.line, paddingVertical: 12 }]}>
        <Glyph name="phone-portrait-outline" /><View style={{ flex: 1 }}><Text style={S.label}>{session.current ? t('thisDevice') : session.deviceLabel}</Text><Body muted>{dateLabel(session.lastSeenAt, language)}</Body></View>
        {!session.current && <TextButton disabled={pending} onPress={async () => { if (await service.revokeSession(session.id)) setSessions(sessions.filter((item) => item.id !== session.id)); }}>{t('revoke')}</TextButton>}
      </View>) : <Body muted>{pending ? t('busy') : 'No active device list is available.'}</Body>)}
      {sheet === 'help' && <>
        <LinkRow icon="school-outline" title={t('replayLessons')} onPress={() => { dismissSheet(); setLesson(0); setRevisitLessons(true); }} />
        <Heading small>{t('helpNoSound')}</Heading><Body>{t('helpNoSoundDetail')}</Body>
        <Heading small>{t('helpNoMessage')}</Heading><Body>{t('helpNoMessageDetail')}</Body>
        <Note>{t('localHistory')}</Note>
        {config?.support?.url && <Button secondary icon="help-buoy-outline" onPress={() => openUrl(config.support.url)}>{t('contactSupport')}</Button>}
        {config?.support?.email && <TextButton onPress={() => openUrl('mailto:' + config.support.email)}>{config.support.email}</TextButton>}
        {config?.support?.phone && <TextButton onPress={() => openUrl('tel:' + config.support.phone)}>{config.support.phone}</TextButton>}
        {config?.support?.privacyUrl && <TextButton onPress={() => openUrl(config.support.privacyUrl)}>{t('privacy')}</TextButton>}
        {config?.support?.termsUrl && <TextButton onPress={() => openUrl(config.support.termsUrl)}>{t('terms')}</TextButton>}
      </>}
      {['signOut', 'delete', 'clearHistory'].includes(sheet) && <>
        <Note warning>{t(sheet === 'delete' ? 'deleteWarning' : sheet === 'clearHistory' ? 'clearWarning' : 'signOutWarning')}</Note>
        <Button danger busy={pending} icon={sheet === 'signOut' ? 'log-out-outline' : 'trash-outline'} onPress={async () => {
          const action = sheet;
          if (action === 'clearHistory') {
            const cleared = await service.perform('clear', async () => { await clearDetectedPayments(); return true; });
            if (cleared) await service.refreshPermissions();
            dismissSheet();
          } else if (await service.signOut(action === 'delete')) { dismissSheet(); stopVoice(); }
        }}>{t(sheet === 'delete' ? 'confirmDelete' : sheet === 'clearHistory' ? 'confirmClear' : 'signOut')}</Button>
        <Button secondary onPress={dismissSheet}>{t('cancel')}</Button>
      </>}
      {failureText && <Text style={S.error} accessibilityRole="alert">{failureText}</Text>}
    </Sheet>}
  </SafeAreaView>;
}

export default function SaasApp() { return <SafeAreaProvider><Gebi /></SafeAreaProvider>; }
const ui = StyleSheet.create({
  header: { minHeight: 82, paddingHorizontal: 24, paddingVertical: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, borderColor: C.line, backgroundColor: C.white, gap: 12 },
  logo: { width: 41, height: 41, backgroundColor: C.green, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  publicScroll: { width: '100%', maxWidth: 1190, alignSelf: 'center', padding: 25, paddingVertical: 50, flexGrow: 1 },
  authLayout: { gap: 30, justifyContent: 'center', alignItems: 'center', width: '100%' },
  authIntro: { gap: 22, maxWidth: 510, width: '100%' },
  authTitle: { fontSize: 58, lineHeight: 65, fontWeight: '800', color: C.dark, letterSpacing: -2.4 },
  authIllustration: { flexDirection: 'row', alignItems: 'center', gap: 22, padding: 23, backgroundColor: C.white, borderWidth: 1, borderColor: '#D5E6DD', borderRadius: 24, maxWidth: 370, transform: [{ rotate: '-2deg' }], marginVertical: 12 },
  soundMark: { width: 80, height: 80, borderRadius: 24, backgroundColor: C.green, justifyContent: 'center', alignItems: 'center' },
  secondary: { backgroundColor: C.white, borderWidth: 1, borderColor: '#C9DDD3' },
  compactButton: { minHeight: 42, paddingVertical: 10, paddingHorizontal: 14, borderRadius: 12 },
  chip: { minHeight: 44, paddingHorizontal: 15, paddingVertical: 11, borderRadius: 12, backgroundColor: C.white, borderWidth: 1, borderColor: C.line, justifyContent: 'center' },
  chipActive: { backgroundColor: C.green, borderColor: C.green },
  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 15, borderRadius: 15, backgroundColor: '#EAF3EF' },
  statusBar: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 18 },
  planPill: { flexDirection: 'row', alignItems: 'center', gap: 7, padding: 11, borderRadius: 100, backgroundColor: C.mint },
  subscriptionCard: { backgroundColor: '#F7FCF9', borderWidth: 1, borderColor: '#D7E9DE', borderRadius: 19, padding: 18, flexDirection: 'row', alignItems: 'center', gap: 14 },
  mainScroll: { padding: 24, gap: 20, paddingBottom: 40, width: '100%', alignSelf: 'center', flexGrow: 1 },
  sideNav: { width: 202, backgroundColor: C.white, padding: 18, paddingTop: 28, gap: 10, borderRightWidth: 1, borderColor: C.line },
  sideNavItem: { minHeight: 53, paddingHorizontal: 17, gap: 14, flexDirection: 'row', alignItems: 'center', borderRadius: 14 },
  navSelected: { backgroundColor: C.mint },
  iconButton: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
  rowIcon: { width: 40, height: 40, backgroundColor: '#EEF6F1', borderRadius: 13, justifyContent: 'center', alignItems: 'center' },
  emptyIcon: { width: 65, height: 65, backgroundColor: '#EBF5EF', borderRadius: 23, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  bankMark: { width: 48, height: 48, backgroundColor: '#E8F2ED', borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  bankChoice: { flexDirection: 'row', alignItems: 'center', gap: 13, padding: 15, borderWidth: 1, borderColor: C.line, borderRadius: 16 },
  lessonIcon: { width: 70, height: 70, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: C.mint, marginBottom: 6 },
  lessonFlow: { flexDirection: 'row', gap: 12, paddingVertical: 25, backgroundColor: '#F5FAF7', borderRadius: 16 },
  spotlight: { borderWidth: 2, borderColor: '#D8A13B' },
  coach: { borderWidth: 1, borderColor: '#E3BC6D', backgroundColor: '#FFFAED', borderRadius: 18, padding: 19, gap: 11 },
  scrim: { flex: 1, backgroundColor: 'rgba(13,35,28,.46)', justifyContent: 'center', alignItems: 'center', padding: 16 },
  sheet: { width: '100%', maxWidth: 600, maxHeight: '90%', backgroundColor: C.white, borderRadius: 23, overflow: 'hidden' },
  toast: { position: 'absolute', bottom: 88, alignSelf: 'center', maxWidth: 600, marginHorizontal: 20, paddingHorizontal: 19, paddingVertical: 14, borderRadius: 15, backgroundColor: C.dark, flexDirection: 'row', alignItems: 'center', gap: 12 },
});
