import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  Switch,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  AccessibilityInfo,
} from "react-native";
import {
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import Ionicons from "@expo/vector-icons/Ionicons";
import { C, S } from "./src/theme";
import { tr, languages } from "./src/i18n";
import { apiReady, request, storeToken } from "./src/api";
import { announce, stopVoice, testVoice, getVoiceState } from "./src/voice";
import { openNotificationSettings } from "./src/notifications";
import { usePaymentService } from "./src/ui/usePaymentService";
import { smsAvailable, enableSms } from "./src/sms";
import { demoTransactions, demoAccounts } from "./src/demo";
const {
  BANKS,
  bankFor,
  phoneNumber,
  minor,
  formatMoney,
  totals,
  uniqueEvents,
} = require("./src/domain.cjs");
const DEMO_ENABLED = process.env.EXPO_PUBLIC_ENABLE_DEMO === "1";
const validTime = (value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const txt = (v, style) => <Text style={style || S.body}>{v}</Text>;
const icon = (name, size = 22, color = C.green) => (
  <Ionicons name={name} size={size} color={color} />
);
function Button({ title, onPress, name, secondary = false, disabled = false }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        S.button,
        secondary && {
          backgroundColor: C.white,
          borderWidth: 1,
          borderColor: C.line,
        },
        (pressed || disabled) && { opacity: disabled ? 0.45 : 0.75 },
      ]}
    >
      {name && icon(name, 19, secondary ? C.green : C.white)}
      <Text
        style={[
          S.buttonText,
          secondary && { color: C.green },
          { textAlign: "center", flexShrink: 1 },
        ]}
      >
        {title}
      </Text>
    </Pressable>
  );
}
function Tag({ title, kind = "neutral" }) {
  let k =
    kind === "verified"
      ? [C.mint, C.green]
      : kind === "detected"
        ? [C.warnBg, C.warn]
        : [C.subtle, C.muted];
  return (
    <View
      style={[
        S.pill,
        { backgroundColor: k[0], alignSelf: "flex-start", flexShrink: 1 },
      ]}
    >
      {txt(title, {
        fontSize: 13,
        fontWeight: "700",
        color: k[1],
        flexShrink: 1,
      })}
    </View>
  );
}
function Mark({ bank, size = 44 }) {
  let b = bankFor(bank);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.32),
        backgroundColor: b.bg,
        justifyContent: "center",
        alignItems: "center",
      }}
    >
      {txt(b.mark, {
        fontWeight: "800",
        fontSize: b.mark.length > 2 ? 12 : 20,
        color: b.color,
      })}
    </View>
  );
}
function Chip({ label, active, onPress }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={{
        paddingHorizontal: 14,
        minHeight: 44,
        paddingVertical: 11,
        borderRadius: 13,
        backgroundColor: active ? C.green : C.white,
        borderWidth: 1,
        borderColor: active ? C.green : C.line,
        justifyContent: "center",
      }}
    >
      {txt(label, {
        fontSize: 14,
        color: active ? C.white : C.ink,
        fontWeight: "600",
      })}
    </Pressable>
  );
}
function Toggle({ label, description, value, onChange, name }) {
  return (
    <View style={[S.row, { minHeight: 54 }]}>
      {name && icon(name, 23)}
      <View style={{ flex: 1, gap: 3 }}>
        {txt(label, S.label)}
        {description && txt(description, S.muted)}
      </View>
      <Switch
        accessibilityLabel={label}
        value={value}
        onValueChange={onChange}
        trackColor={{ false: "#CBD5D0", true: "#80CBA8" }}
        thumbColor={value ? C.green : "#FFF"}
      />
    </View>
  );
}
function PaymentRow({ p, t, onPress, hide = false, locale = "en-US" }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${bankFor(p.bank).name}, ${hide ? "" : formatMoney(p.amountMinor) + " ETB"}, ${t(p.status === "demo" ? "sample" : p.status)}`}
      onPress={onPress}
      style={({ pressed }) => [
        S.row,
        { paddingVertical: 13, minHeight: 72, opacity: pressed ? 0.65 : 1 },
      ]}
    >
      <Mark bank={p.bank} />
      <View style={{ flex: 1, gap: 4, minWidth: 0 }}>
        {txt(bankFor(p.bank).name, {
          fontWeight: "700",
          color: C.ink,
          fontSize: 15,
        })}
        {txt(
          new Date(p.at).toLocaleString(locale, {
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            timeZone: "Africa/Addis_Ababa",
          }),
          S.muted,
        )}
        <Tag
          title={t(p.status === "demo" ? "sample" : p.status)}
          kind={p.status}
        />
      </View>
      <View style={{ alignItems: "flex-end", flexShrink: 1, maxWidth: "42%" }}>
        {txt(hide ? "••••" : `+${formatMoney(p.amountMinor)}`, {
          fontWeight: "800",
          fontSize: 16,
          color: C.green,
          textAlign: "right",
        })}
        {txt("ETB", S.muted)}
      </View>
      {icon("chevron-forward", 15, C.muted)}
    </Pressable>
  );
}
function Field({ label, ...props }) {
  return (
    <View style={{ gap: 7 }}>
      {txt(label, S.label)}
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor="#86928B"
        style={S.input}
        {...props}
      />
    </View>
  );
}
function Logo() {
  return (
    <View style={S.row}>
      <View
        style={{
          width: 43,
          height: 43,
          backgroundColor: C.green,
          borderRadius: 14,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {icon("radio", 26, C.white)}
      </View>
      <Text
        style={{
          fontSize: 29,
          fontWeight: "900",
          letterSpacing: -1.4,
          color: C.ink,
        }}
      >
        gebi<Text style={{ color: C.green }}>.</Text>
      </Text>
    </View>
  );
}
function LangSelect({ value, onChange }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {languages.map((l) => (
        <Chip
          key={l.id}
          label={l.label}
          active={value === l.id}
          onPress={() => onChange(l.id)}
        />
      ))}
    </View>
  );
}
function ErrorText({ value }) {
  return value ? (
    <Text accessibilityLiveRegion="polite" style={S.error}>
      {value}
    </Text>
  ) : null;
}
function Sheet({ open, onClose, title, children, closeLabel = "Close" }) {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [contentHeight, setContentHeight] = useState(height);
  const [headerHeight, setHeaderHeight] = useState(84);
  const maximumHeight = Math.floor(height * 0.92);
  // A bounded height must pass through every flex parent to the ScrollView.
  // Measuring the content keeps short dialogs compact and long forms scrollable.
  const sheetHeight = Math.min(
    maximumHeight,
    contentHeight + headerHeight + insets.bottom,
  );
  return (
    <Modal
      visible={!!open}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={{
          flex: 1,
          backgroundColor: "#0D302A77",
          justifyContent: "flex-end",
        }}
      >
        <Pressable
          onPress={onClose}
          accessibilityLabel={closeLabel}
          style={{ flex: 1 }}
        />
        <View
          style={{
            backgroundColor: C.paper,
            borderTopLeftRadius: 28,
            borderTopRightRadius: 28,
            height: sheetHeight,
            maxHeight: "92%",
            flexShrink: 1,
            minHeight: 0,
            overflow: "hidden",
            width: "100%",
            maxWidth: 660,
            alignSelf: "center",
          }}
        >
          <SafeAreaView edges={["bottom"]} style={{ flex: 1, minHeight: 0 }}>
            <View
              onLayout={(event) =>
                setHeaderHeight(event.nativeEvent.layout.height)
              }
              style={[
                S.between,
                { paddingHorizontal: 22, paddingTop: 14, paddingBottom: 10 },
              ]}
            >
              <Text style={[S.h2, { flex: 1 }]}>{title}</Text>
              <Pressable
                onPress={onClose}
                accessibilityRole="button"
                accessibilityLabel={closeLabel}
                style={{
                  width: 48,
                  height: 48,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {icon("close", 25)}
              </Pressable>
            </View>
            <ScrollView
              style={{ flex: 1, minHeight: 0 }}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              onContentSizeChange={(_width, measuredHeight) =>
                setContentHeight(measuredHeight)
              }
              contentContainerStyle={{
                paddingHorizontal: 22,
                paddingTop: 10,
                paddingBottom: 24,
                gap: 18,
              }}
            >
              {children}
            </ScrollView>
          </SafeAreaView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
function StatusLine({ label, value, positive = false }) {
  return (
    <View style={[S.between, { alignItems: "flex-start" }]}>
      <Text style={[S.muted, { flex: 1 }]}>{label}</Text>
      <Text
        style={[
          S.label,
          { flex: 1, textAlign: "right", color: positive ? C.green : C.ink },
        ]}
      >
        {value}
      </Text>
    </View>
  );
}
function Chart({ rows, lang, label, dailyTotals }) {
  const locale =
    languages.find((language) => language.id === lang)?.locale || "en-US";
  const now = new Date();
  const days = Array.isArray(dailyTotals)
    ? dailyTotals.map((day) => ({
        key: day.date,
        label: new Date(`${day.date}T12:00:00+03:00`).toLocaleDateString(
          locale,
          { day: "numeric", month: "short", timeZone: "Africa/Addis_Ababa" },
        ),
        val: day.amountMinor,
      }))
    : Array.from({ length: 7 }, (_, index) => {
        const date = new Date(now);
        date.setDate(date.getDate() - 6 + index);
        return {
          key: index,
          label: date.toLocaleDateString(locale, { weekday: "short" }),
          val: rows
            .filter(
              (payment) =>
                new Date(payment.at).toDateString() === date.toDateString(),
            )
            .reduce((total, payment) => total + payment.amountMinor, 0),
        };
      });
  if (!days.length) return null;
  const max = Math.max(1, ...days.map((day) => day.val));
  const labelEvery = Math.max(1, Math.ceil(days.length / 5));
  return (
    <View
      accessibilityLabel={label}
      style={{
        flexDirection: "row",
        alignItems: "flex-end",
        justifyContent: "space-between",
        gap: 3,
        height: 134,
      }}
    >
      {days.map((day, index) => (
        <View key={day.key} style={{ flex: 1, alignItems: "center", gap: 8 }}>
          <View
            style={{
              height: 96,
              width: "90%",
              maxWidth: 48,
              justifyContent: "flex-end",
            }}
          >
            <View
              style={{
                height: Math.max(2, Math.round((day.val / max) * 96)),
                backgroundColor:
                  index === days.length - 1 ? C.green : "#A9DAC1",
                borderRadius: 5,
              }}
            />
          </View>
          <Text numberOfLines={1} style={[S.muted, { fontSize: 12 }]}>
            {index % labelEvery === 0 || index === days.length - 1
              ? day.label
              : " "}
          </Text>
        </View>
      ))}
    </View>
  );
}
function AppMain() {
  const { width } = useWindowDimensions();
  const wide = width >= 760;
  const paymentService = usePaymentService();
  const {
    mode,
    token,
    loading,
    profile,
    accounts,
    tx,
    localTx,
    settings,
    notice,
    network,
    service,
    lastSync,
    refreshing,
    today,
    history,
    sessions,
    deviceNotifications,
    setProfile,
    setAccounts,
    setTx,
    setSettings,
    setNotice,
  } = paymentService;
  const [busy, setBusy] = useState(false),
    [phone, setPhone] = useState(""),
    [code, setCode] = useState(""),
    [challenge, setChallenge] = useState(null),
    [error, setError] = useState(""),
    [tab, setTab] = useState("home"),
    [period, setPeriod] = useState("today"),
    [filter, setFilter] = useState("all"),
    [query, setQuery] = useState(""),
    [sheet, setSheet] = useState(null),
    [selected, setSelected] = useState(null),
    [form, setForm] = useState({ bank: "cbe", nickname: "", last4: "" }),
    [hide, setHide] = useState(false),
    [resendAt, setResendAt] = useState(0),
    [clock, setClock] = useState(Date.now()),
    [reduced, setReduced] = useState(false),
    [voiceState, setVoiceState] = useState(null);
  const t = (key) => tr(settings.language, key);
  const state = useRef({}),
    running = useRef(false),
    fade = useRef(new Animated.Value(1)).current;
  state.current = { mode, token, settings, accounts, tx, profile };
  const patch = (key, value) =>
    setSettings((current) => ({ ...current, [key]: value }));
  const voiceError = (error) =>
    setNotice(
      tr(
        state.current.settings.language,
        ["QUEUE_FULL", "VOICE_TIMEOUT", "VOICE_PLAYBACK_FAILED"].includes(
          error?.code,
        )
          ? "speechNeedsReview"
          : "noVoice",
      ),
    );
  const say = (payment, manual = false) =>
    announce(payment, state.current.settings, voiceError, { manual });
  const testSound = () => {
    testVoice(state.current.settings, voiceError);
    getVoiceState(state.current.settings)
      .then(setVoiceState)
      .catch(() => {});
  };
  const update = () =>
    paymentService.refresh({
      full: true,
      manual: true,
      history: tab === "activity",
    });
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled()
      .then(setReduced)
      .catch(() => {});
    const subscription = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReduced,
    );
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    if (reduced) {
      fade.setValue(1);
      return;
    }
    fade.setValue(0.82);
    Animated.timing(fade, {
      toValue: 1,
      duration: 180,
      useNativeDriver: Platform.OS !== "web",
    }).start();
  }, [tab, mode, reduced, fade]);
  useEffect(() => {
    if (!challenge) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [challenge]);
  useEffect(() => {
    let active = true;
    getVoiceState(settings)
      .then((result) => {
        if (active) setVoiceState(result);
      })
      .catch(() => {
        if (active) setVoiceState({ available: false });
      });
    return () => {
      active = false;
    };
  }, [settings.voiceLanguage]);
  useEffect(() => {
    if (mode !== "live" || tab !== "activity") return;
    const timer = setTimeout(
      () => paymentService.loadHistory({ period, bank: filter, text: query }),
      250,
    );
    return () => clearTimeout(timer);
  }, [mode, tab, period, filter, query, paymentService.loadHistory]);
  const allTx = mode === "demo" ? tx : uniqueEvents(tx, localTx);
  const matchingTx = allTx.filter(
    (payment) =>
      (filter === "all" || payment.bank === filter) &&
      `${bankFor(payment.bank).name} ${payment.reference}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const summary =
    mode === "live"
      ? {
          amount: history.summary?.amountMinor ?? null,
          count: history.summary?.count ?? null,
          list: history.transactions,
        }
      : totals(matchingTx, period);
  const visible = summary.list;
  const todayTotals =
    mode === "demo"
      ? totals(tx)
      : {
          amount: today?.amountMinor ?? null,
          count: today?.count ?? null,
          verified: today?.amountMinor ?? null,
        };
  const syncLabel = lastSync
    ? new Date(lastSync).toLocaleTimeString(
        languages.find((language) => language.id === settings.language)?.locale,
        { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Addis_Ababa" },
      )
    : "—";
  const run = async (fn) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      const key =
        e.status === 429
          ? "tooMany"
          : e.status === 503 || e.code === "API_NOT_CONFIGURED"
            ? "notReady"
            : e.status === 401 && challenge
              ? "expiredCode"
              : "network";
      setError(tr(state.current.settings.language, key));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  const startDemo = () => {
    if (!DEMO_ENABLED) return;
    paymentService.enterDemo({
      accounts: demoAccounts.map((account) => ({ ...account })),
      transactions: demoTransactions(),
    });
    setTab("home");
    setPeriod("today");
    setFilter("all");
    setQuery("");
    setHide(false);
    setError("");
  };
  const login = () =>
    run(async () => {
      const number = phoneNumber(phone);
      if (!number) {
        setError(t("invalidPhone"));
        return;
      }
      if (!apiReady) {
        setError(t("notReady"));
        return;
      }
      const res = await request("/v1/auth/start", {
        method: "POST",
        body: { phone: number },
      });
      setChallenge(res.challenge);
      setCode("");
      setResendAt(Date.now() + 60000);
      setClock(Date.now());
      setNotice("");
    });
  const verify = () =>
    run(async () => {
      if (!/^\d{6}$/.test(code)) {
        setError(t("invalidCode"));
        return;
      }
      const data = await request("/v1/auth/verify", {
        method: "POST",
        body: { challenge, code },
      });
      await storeToken(data.token);
      setTab("home");
      setCode("");
      setChallenge(null);
      setPhone("");
      await paymentService.connect(data.token);
    });
  const signOut = async (del = false) => {
    await paymentService.signOut(del);
    setSheet(null);
    setError("");
    setSelected(null);
    setFilter("all");
    setQuery("");
    setChallenge(null);
  };
  const saveAccount = () =>
    run(async () => {
      if (
        !form.nickname?.trim() ||
        !/^\d{4}$/.test(form.last4) ||
        !BANKS.some((b) => b.id === form.bank)
      ) {
        setError(t("invalidAccount"));
        return;
      }
      const body = {
        bank: form.bank,
        nickname: form.nickname.trim(),
        last4: form.last4,
      };
      if (mode === "live") {
        await request(form.id ? `/v1/accounts/${form.id}` : "/v1/accounts", {
          token,
          method: form.id ? "PATCH" : "POST",
          body,
        });
        await update();
      } else
        setAccounts((a) =>
          form.id
            ? a.map((x) => (x.id === form.id ? { ...x, ...body } : x))
            : [...a, { ...body, id: `demo-${Date.now()}`, linked: false }],
        );
      setSheet(null);
    });
  const removeAccount = (a) =>
    run(async () => {
      if (mode === "live") {
        await request(`/v1/accounts/${a.id}`, { token, method: "DELETE" });
        await update();
      } else setAccounts((list) => list.filter((x) => x.id !== a.id));
      setSheet(null);
    });
  const add = () => {
    setError("");
    setForm({ bank: "cbe", nickname: "", last4: "" });
    setSheet("bank");
  };
  const openSample = () => {
    if (!DEMO_ENABLED || mode !== "demo") return;
    setError("");
    setForm({ bank: "cbe", amount: "250.00" });
    setSheet("sample");
  };
  const sample = () => {
    if (!DEMO_ENABLED || mode !== "demo") return;
    const amountMinor = minor(form.amount);
    if (!amountMinor || !BANKS.some((b) => b.id === form.bank)) {
      setError(t("invalidAmount"));
      return;
    }
    const id = `sample-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const payment = {
      id,
      reference: `SAMPLE-${id.slice(7)}`,
      bank: form.bank,
      status: "demo",
      amountMinor,
      at: new Date().toISOString(),
    };
    if (mode === "demo") setTx((list) => [payment, ...list]);
    setSheet(null);
    setError("");
    say(payment);
  };
  const saveHours = () => {
    if (
      !validTime(form.quietStart) ||
      !validTime(form.quietEnd) ||
      form.quietStart === form.quietEnd
    ) {
      setError(t("invalidHours"));
      return;
    }
    setSettings((value) => ({
      ...value,
      quietStart: form.quietStart,
      quietEnd: form.quietEnd,
    }));
    setError("");
    setSheet(null);
  };
  const push = () =>
    run(async () => {
      if (mode !== "live") {
        setError(t("notReady"));
        return;
      }
      try {
        await paymentService.registerNotifications();
      } catch {
        await paymentService.refreshNotificationState();
        setError(t("notificationRegistrationFailed"));
      }
    });
  const allowSms = () =>
    run(async () => {
      if (mode !== "live" || !smsAvailable) {
        setError(t("notReady"));
        return;
      }
      const ok = await enableSms();
      if (!ok) {
        setError(t("notReady"));
        return;
      }
      patch("sms", true);
    });
  const title = (k) => txt(t(k), S.h1);
  const rows = (list, filtered = false) =>
    list.length ? (
      list.map((p, i) => (
        <React.Fragment key={p.id}>
          <PaymentRow
            p={p}
            t={t}
            hide={hide}
            locale={languages.find((l) => l.id === settings.language)?.locale}
            onPress={() => {
              setSelected(p);
              setSheet("detail");
            }}
          />
          {i < list.length - 1 && <View style={S.line} />}
        </React.Fragment>
      ))
    ) : (
      <View style={S.empty}>
        {icon("receipt-outline", 34, C.muted)}
        {txt(t(filtered ? "noResults" : "none"), [
          S.muted,
          { textAlign: "center" },
        ])}
        {filtered && (
          <Button
            title={t("clearFilters")}
            secondary
            onPress={() => {
              setFilter("all");
              setQuery("");
            }}
          />
        )}
      </View>
    );
  if (loading)
    return (
      <View
        style={[S.screen, { alignItems: "center", justifyContent: "center" }]}
      >
        <Logo />
        <ActivityIndicator color={C.green} />
      </View>
    );
  if (mode === "restoring" || (mode === "live" && network === "expired"))
    return (
      <SafeAreaView style={S.screen}>
        <View
          style={{
            flex: 1,
            justifyContent: "center",
            padding: 24,
            gap: 22,
            maxWidth: 560,
            width: "100%",
            alignSelf: "center",
          }}
        >
          <Logo />
          <View style={S.card}>
            {icon(
              network === "expired"
                ? "lock-closed-outline"
                : "cloud-offline-outline",
              36,
            )}
            {txt(
              t(
                network === "expired"
                  ? "sessionExpiredTitle"
                  : "reconnectTitle",
              ),
              S.h2,
            )}
            {txt(
              t(network === "expired" ? "sessionExpired" : "reconnectMessage"),
              S.body,
            )}
            {network !== "expired" && (
              <Button
                title={t("retryConnection")}
                disabled={busy}
                onPress={() => run(() => paymentService.connect())}
              />
            )}
            <Button
              title={t(network === "expired" ? "signInAgain" : "logout")}
              secondary
              disabled={busy}
              onPress={() => run(() => signOut())}
            />
            <ErrorText value={error} />
          </View>
        </View>
      </SafeAreaView>
    );
  if (!mode)
    return (
      <SafeAreaView style={S.screen}>
        <StatusBar barStyle="dark-content" />
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{
              flexGrow: 1,
              justifyContent: "center",
              padding: 24,
              gap: 25,
              width: "100%",
              maxWidth: 530,
              alignSelf: "center",
            }}
          >
            <Logo />
            <LangSelect
              value={settings.language}
              onChange={(l) => patch("language", l)}
            />
            <View style={[S.hero, { padding: 27, gap: 20 }]}>
              <View
                style={{
                  width: 58,
                  height: 58,
                  borderRadius: 20,
                  backgroundColor: "#FFFFFF22",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {icon("radio-outline", 34, "#A5E6C4")}
              </View>
              <Text
                style={{
                  fontSize: 36,
                  fontWeight: "800",
                  letterSpacing: -1,
                  color: C.white,
                }}
              >
                {t("welcome")}
              </Text>
              {txt(t("intro"), {
                fontSize: 16,
                lineHeight: 24,
                color: "#C8E5DB",
              })}
            </View>
            <View style={{ gap: 16 }}>
              {challenge ? (
                <>
                  <Text style={S.h2}>{t("otp")}</Text>
                  {txt(t("enterCode"), S.muted)}
                  <Field
                    label={t("otp")}
                    value={code}
                    onChangeText={(value) => setCode(value.replace(/\D/g, ""))}
                    keyboardType="number-pad"
                    textContentType="oneTimeCode"
                    maxLength={6}
                  />
                  <Button
                    title={busy ? t("waiting") : t("verify")}
                    onPress={verify}
                    disabled={busy}
                  />
                  {txt(
                    `${t("currentPhone")} ${phoneNumber(phone) || phone}`,
                    S.muted,
                  )}
                  <Button
                    title={
                      resendAt > clock
                        ? `${t("resend")} (${Math.ceil((resendAt - clock) / 1000)}s)`
                        : t("resend")
                    }
                    secondary
                    disabled={busy || resendAt > clock}
                    onPress={login}
                  />
                  <Button
                    title={t("changePhone")}
                    secondary
                    disabled={busy}
                    onPress={() => {
                      setChallenge(null);
                      setCode("");
                      setError("");
                    }}
                  />
                </>
              ) : !apiReady ? (
                <View style={S.card}>
                  {icon("cloud-offline-outline", 30)}
                  {txt(t("setupTitle"), S.h2)}
                  {txt(t("setupPending"), S.body)}
                  {DEMO_ENABLED && (
                    <Button title={t("demo")} secondary onPress={startDemo} />
                  )}
                </View>
              ) : (
                <>
                  <Field
                    label={t("phone")}
                    value={phone}
                    onChangeText={setPhone}
                    keyboardType="phone-pad"
                    autoComplete="tel"
                    editable={apiReady}
                    placeholder="+251 9XX XXX XXX"
                  />
                  <Button
                    title={busy ? t("waiting") : t("requestCode")}
                    onPress={login}
                    disabled={busy || !apiReady}
                  />
                  {!apiReady && txt(t("setupPending"), S.muted)}
                  {txt(t("agree"), S.muted)}
                  {DEMO_ENABLED && (
                    <Button
                      title={t("demo")}
                      secondary
                      disabled={busy}
                      onPress={startDemo}
                    />
                  )}
                </>
              )}
              <ErrorText value={error} />
              {notice && txt(notice, S.muted)}
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    );
  const serviceCard = mode === "live" && (
    <View style={S.card}>
      {txt(t("monitor"), S.h2)}
      <StatusLine
        label={t("paymentService")}
        value={
          service
            ? t(
                service.paymentWebhookConfigured
                  ? "serviceConfigured"
                  : "serviceNotConfigured",
              )
            : "—"
        }
        positive={!!service?.paymentWebhookConfigured}
      />
      <StatusLine
        label={t("matchedAccounts")}
        value={service ? String(service.linkedAccounts) : "—"}
        positive={!!service?.linkedAccounts}
      />
      {txt(t("providerHint"), S.muted)}
      {service?.notifications?.failed > 0 && (
        <Text style={S.error}>
          {t("alertFailures")}: {service.notifications.failed}
        </Text>
      )}
    </View>
  );
  const notificationCard = mode === "live" && (
    <View style={S.card}>
      {txt(t("deviceNotifications"), S.h2)}
      {Platform.OS === "web" ? (
        txt(t("notificationsNative"), S.muted)
      ) : (
        <>
          <StatusLine
            label={t("permissions")}
            value={
              !deviceNotifications
                ? "—"
                : t(
                    deviceNotifications.granted
                      ? "permissionGranted"
                      : deviceNotifications.status === "denied"
                        ? "permissionDenied"
                        : "permissionUnknown",
                  )
            }
            positive={!!deviceNotifications?.granted}
          />
          <StatusLine
            label={t("deviceNotifications")}
            value={
              service
                ? t(
                    service.currentSessionPushRegistered
                      ? "notificationRegistered"
                      : "notificationNotRegistered",
                  )
                : "—"
            }
            positive={!!service?.currentSessionPushRegistered}
          />
          {deviceNotifications?.channelEnabled === false && (
            <Text style={S.error}>{t("notificationChannelOff")}</Text>
          )}
          {deviceNotifications &&
            !deviceNotifications.configured &&
            txt(t("notificationsSetup"), S.muted)}
          {(deviceNotifications?.status === "denied" ||
            deviceNotifications?.channelEnabled === false) && (
            <Button
              title={t("openDeviceSettings")}
              secondary
              onPress={() => run(() => openNotificationSettings())}
            />
          )}
          {!service?.currentSessionPushRegistered && (
            <Button
              title={t("permissions")}
              onPress={push}
              disabled={busy || !deviceNotifications?.configured}
            />
          )}
          {service?.currentSessionPushRegistered && (
            <Button
              title={t("stopDeviceAlerts")}
              secondary
              onPress={() => {
                setError("");
                setSheet("stopAlerts");
              }}
            />
          )}
        </>
      )}
      <StatusLine
        label={t("voiceLanguage")}
        value={
          voiceState
            ? t(voiceState.available ? "voiceAvailable" : "voiceUnavailable")
            : "—"
        }
        positive={!!voiceState?.available}
      />
      {txt(t("alertsDeliveryHint"), S.muted)}
      {Platform.OS === "android" && smsAvailable && (
        <>
          <Text style={S.muted}>{t("smsExplain")}</Text>
          <Toggle
            label={t("sms")}
            value={settings.sms}
            onChange={(value) => (value ? allowSms() : patch("sms", false))}
          />
        </>
      )}
      <ErrorText value={error} />
    </View>
  );
  const home = (
    <>
      <View style={S.between}>
        <View style={{ flex: 1, gap: 5 }}>
          {txt(t("subtitle"), S.eyebrow)}
          {title("home")}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("profile")}
          onPress={() => setTab("profile")}
          style={{
            width: 50,
            height: 50,
            borderRadius: 17,
            backgroundColor: C.mint,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {icon("person-outline", 25)}
        </Pressable>
      </View>
      <View
        style={
          wide
            ? { flexDirection: "row", gap: 18, alignItems: "stretch" }
            : { gap: 16 }
        }
      >
        <View style={[S.hero, wide && { flex: 1.35 }]}>
          <View style={S.between}>
            {txt(t(mode === "demo" ? "todaySummary" : "verifiedToday"), {
              fontSize: 14,
              color: "#BCE0D1",
              fontWeight: "600",
            })}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(hide ? "show" : "hide")}
              onPress={() => setHide(!hide)}
              style={{
                width: 48,
                height: 48,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {icon(hide ? "eye-off-outline" : "eye-outline", 23, "#D6ECE2")}
            </Pressable>
          </View>
          <Text
            adjustsFontSizeToFit
            numberOfLines={1}
            style={{
              fontSize: 40,
              fontWeight: "800",
              letterSpacing: -1.6,
              color: C.white,
            }}
          >
            {hide
              ? "••••••"
              : todayTotals.amount === null
                ? "—"
                : formatMoney(todayTotals.amount)}{" "}
            <Text style={{ fontSize: 19, fontWeight: "600" }}>ETB</Text>
          </Text>
          {txt(`${todayTotals.count ?? "—"} ${t("payments")} · ${t("today")}`, {
            fontSize: 14,
            color: "#BCE0D1",
          })}
          <View style={{ height: 1, backgroundColor: "#FFFFFF24" }} />
          {txt(mode === "demo" ? t("demoOnly") : t("ethiopiaTime"), {
            fontSize: 13,
            color: "#BCE0D1",
            lineHeight: 19,
          })}
        </View>
        <View style={[S.card, wide && { flex: 1, justifyContent: "center" }]}>
          <Toggle
            label={t("voice")}
            description={t(settings.voice ? "voiceOn" : "voiceOff")}
            name="volume-high-outline"
            value={settings.voice}
            onChange={(v) => {
              patch("voice", v);
              if (!v) stopVoice();
            }}
          />
          <Button
            title={t("listen")}
            secondary
            name="play-circle-outline"
            onPress={testSound}
          />
          {DEMO_ENABLED && mode === "demo" && (
            <Button
              title={t("testPayment")}
              secondary
              name="add-circle-outline"
              onPress={openSample}
            />
          )}
        </View>
      </View>
      {serviceCard}
      <View style={S.between}>
        {txt(t("recent"), S.h2)}
        <Pressable
          accessibilityRole="button"
          onPress={() => setTab("activity")}
          style={{ minHeight: 44, justifyContent: "center" }}
        >
          {txt(t("seeAll"), {
            fontSize: 14,
            color: C.green,
            fontWeight: "700",
          })}
        </Pressable>
      </View>
      <View style={S.card}>
        {allTx.length ? (
          rows(allTx.slice(0, 5))
        ) : (
          <View style={S.empty}>
            {icon("receipt-outline", 32, C.muted)}
            {txt(t("paymentsWaiting"), S.h2)}
            {txt(t("paymentsWaitingHint"), [S.muted, { textAlign: "center" }])}
            <Button
              title={t("manage")}
              secondary
              onPress={() => setTab("accounts")}
            />
          </View>
        )}
      </View>
    </>
  );
  const activity = (
    <>
      {title("activity")}
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        {["today", "week", "month"].map((p) => (
          <Chip
            key={p}
            active={period === p}
            onPress={() => setPeriod(p)}
            label={t(p)}
          />
        ))}
      </View>
      <View style={S.card}>
        {txt(t("received"), S.muted)}
        {txt(
          hide
            ? "••••"
            : `${summary.amount === null ? "—" : formatMoney(summary.amount)} ETB`,
          S.h1,
        )}
        {txt(`${summary.count ?? "—"} ${t("payments")}`, S.muted)}
        {txt(t(mode === "live" ? "dailyIncoming" : "weekChart"), S.label)}
        <Chart
          rows={matchingTx}
          lang={settings.language}
          label={t("dailyIncoming")}
          dailyTotals={mode === "live" ? history.dailyTotals : undefined}
        />
        {mode === "live" && txt(t("ethiopiaTime"), S.muted)}
      </View>
      <Field
        label={t("search")}
        value={query}
        onChangeText={setQuery}
        placeholder={t("search")}
      />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 8 }}
      >
        {[{ id: "all", short: t("all") }, ...BANKS].map((b) => (
          <Chip
            key={b.id}
            label={b.short}
            active={filter === b.id}
            onPress={() => setFilter(b.id)}
          />
        ))}
      </ScrollView>
      {mode === "live" && history.stale && (
        <Button
          title={t("newPaymentsAvailable")}
          secondary
          onPress={() =>
            paymentService.loadHistory({ period, bank: filter, text: query })
          }
        />
      )}
      {mode === "live" && history.error && (
        <View style={S.card}>
          <Text style={S.error}>{t("historyUnavailable")}</Text>
          <Button
            title={t("retryHistory")}
            secondary
            onPress={() =>
              paymentService.loadHistory({ period, bank: filter, text: query })
            }
          />
        </View>
      )}
      <View style={S.card}>
        {mode === "live" && history.loading && !visible.length ? (
          <View style={S.empty}>
            <ActivityIndicator color={C.green} />
            {txt(t("historyLoading"), S.muted)}
          </View>
        ) : (
          rows(visible, !!query || filter !== "all")
        )}
        {mode === "live" && history.hasMore && (
          <Button
            title={t(history.loading ? "historyLoading" : "loadMore")}
            secondary
            disabled={history.loading}
            onPress={() =>
              paymentService.loadHistory(
                {
                  period,
                  bank: filter,
                  text: query,
                  before: history.nextCursor,
                },
                { append: true },
              )
            }
          />
        )}
        {mode === "live" &&
          history.summary &&
          txt(
            `${t("recordCount")}: ${visible.length} · ${t("historyScope")}`,
            S.muted,
          )}
      </View>
    </>
  );
  const accountPage = (
    <>
      {title("accounts")}
      {txt(t("accountHint"), S.muted)}
      <View style={S.card}>
        {txt(t("manage"), S.h2)}
        {accounts.length
          ? accounts.map((a, i) => (
              <React.Fragment key={a.id}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setForm(a);
                    setError("");
                    setSheet("bank");
                  }}
                  style={[S.row, { minHeight: 66 }]}
                >
                  <Mark bank={a.bank} />
                  <View style={{ flex: 1, gap: 5 }}>
                    {txt(a.nickname, S.label)}
                    {txt(`${bankFor(a.bank).short} · •••• ${a.last4}`, S.muted)}
                    <Tag
                      title={t(
                        mode === "demo"
                          ? "demoAccount"
                          : a.linked
                            ? "linked"
                            : "unlinked",
                      )}
                      kind={a.linked ? "verified" : "neutral"}
                    />
                  </View>
                  {icon("chevron-forward", 20)}
                </Pressable>
                {i < accounts.length - 1 && <View style={S.line} />}
              </React.Fragment>
            ))
          : txt(t("noAccounts"), S.muted)}
        <Button title={t("add")} name="add" onPress={add} />
      </View>
      {serviceCard}
      {notificationCard}
    </>
  );
  const profilePage = (
    <>
      {title("profile")}
      <View style={S.card}>
        <View style={S.row}>
          <View
            style={{
              width: 56,
              height: 56,
              backgroundColor: C.mint,
              borderRadius: 18,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {icon("person", 28)}
          </View>
          <View style={{ flex: 1, gap: 5 }}>
            {txt(profile.name || t("account"), S.h2)}
            {txt(mode === "demo" ? t("demoMode") : profile.phone, S.muted)}
          </View>
        </View>
        <Button
          title={t("name")}
          secondary
          onPress={() => {
            setForm({ name: profile.name });
            setError("");
            setSheet("name");
          }}
        />
      </View>
      <View style={S.card}>
        {txt(t("language"), S.h2)}
        <LangSelect
          value={settings.language}
          onChange={(l) => patch("language", l)}
        />
        <View style={S.line} />
        {txt(t("voiceLanguage"), S.h2)}
        <LangSelect
          value={settings.voiceLanguage}
          onChange={(l) => patch("voiceLanguage", l)}
        />
        <Button
          title={t("listen")}
          secondary
          name="play-outline"
          onPress={testSound}
        />
        {voiceState &&
          txt(
            t(voiceState.available ? "voiceAvailable" : "voiceUnavailable"),
            S.muted,
          )}
        <View style={S.line} />
        {txt(t("ethiopiaTime"), S.muted)}
        <Toggle
          label={t("quiet")}
          name="moon-outline"
          value={settings.quiet}
          onChange={(v) => patch("quiet", v)}
        />
        {settings.quiet && (
          <>
            {txt(`${settings.quietStart} – ${settings.quietEnd}`, S.label)}
            {txt(t("quietHint"), S.muted)}
            <Button
              title={t("setHours")}
              secondary
              onPress={() => {
                setForm({
                  quietStart: settings.quietStart,
                  quietEnd: settings.quietEnd,
                });
                setError("");
                setSheet("quiet");
              }}
            />
          </>
        )}
        <Toggle
          label={t("privacy")}
          value={settings.hideAmount}
          onChange={(v) => patch("hideAmount", v)}
          name="eye-off-outline"
        />
      </View>
      <View style={S.card}>
        {txt(t("security"), S.h2)}
        {txt(t("accountHint"), S.muted)}
        {mode === "live" && (
          <Button
            title={t("sessions")}
            secondary
            disabled={busy}
            onPress={() =>
              run(async () => {
                await paymentService.loadSessions();
                setSheet("sessions");
              })
            }
          />
        )}
        <Button
          title={t("logout")}
          secondary
          onPress={() => run(() => signOut(false))}
        />
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            setError("");
            setSheet("delete");
          }}
          style={{ padding: 12, minHeight: 48, alignItems: "center" }}
        >
          {txt(t(mode === "demo" ? "deleteLocal" : "delete"), {
            color: C.danger,
            fontWeight: "700",
          })}
        </Pressable>
        <ErrorText value={error} />
      </View>
    </>
  );
  return (
    <SafeAreaView style={S.screen} edges={["top", "bottom"]}>
      <StatusBar barStyle="dark-content" />
      <View style={S.shell}>
        <View
          style={{
            paddingHorizontal: 20,
            paddingVertical: 10,
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
          }}
        >
          <Logo />
          <Tag title={mode === "demo" ? t("demoMode") : t("live")} />
        </View>
        {mode === "live" && (
          <View style={{ paddingHorizontal: 20, paddingBottom: 10, gap: 8 }}>
            <View style={S.between}>
              <View style={{ flex: 1, gap: 3 }}>
                <Text
                  style={[
                    S.label,
                    { color: network === "online" ? C.green : C.warn },
                  ]}
                >
                  {t(
                    {
                      online: "connectionOnline",
                      offline: "connectionOffline",
                      connecting: "connectionConnecting",
                      expired: "connectionExpired",
                      unconfigured: "connectionUnconfigured",
                    }[network] || "connectionConnecting",
                  )}
                </Text>
                {txt(`${t("lastSync")}: ${syncLabel} · UTC+3`, S.muted)}
              </View>
              <Pressable
                accessibilityRole="button"
                disabled={refreshing}
                onPress={update}
                style={{ minHeight: 44, padding: 10, justifyContent: "center" }}
              >
                {refreshing ? (
                  <ActivityIndicator color={C.green} />
                ) : (
                  txt(
                    t(network === "offline" ? "retryConnection" : "refresh"),
                    S.label,
                  )
                )}
              </Pressable>
            </View>
            {network === "offline" && txt(t("offlineRecords"), S.muted)}
          </View>
        )}
        {notice ? (
          <View
            style={{
              padding: 12,
              marginHorizontal: 20,
              backgroundColor: C.warnBg,
              borderRadius: 12,
            }}
          >
            <View style={S.row}>
              <Text
                accessibilityLiveRegion="polite"
                style={{ flex: 1, color: C.warn, fontSize: 14, lineHeight: 21 }}
              >
                {notice}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("close")}
                onPress={() => setNotice("")}
                style={{
                  width: 44,
                  height: 44,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {icon("close", 20, C.warn)}
              </Pressable>
            </View>
          </View>
        ) : null}
        <Animated.View style={{ flex: 1, opacity: fade }}>
          <ScrollView
            key={tab}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={[
              S.scroll,
              { paddingHorizontal: wide ? 28 : 18 },
            ]}
          >
            {
              { home, activity, accounts: accountPage, profile: profilePage }[
                tab
              ]
            }
          </ScrollView>
        </Animated.View>
        <View style={S.nav}>
          {[
            { id: "home", name: "home-outline" },
            { id: "activity", name: "pulse-outline" },
            { id: "accounts", name: "wallet-outline" },
            { id: "profile", name: "person-circle-outline" },
          ].map((n) => (
            <Pressable
              key={n.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === n.id }}
              onPress={() => {
                setError("");
                setTab(n.id);
              }}
              style={S.navItem}
            >
              {icon(n.name, 24, tab === n.id ? C.green : C.muted)}
              {txt(t(n.id), {
                fontSize: 14,
                fontWeight: tab === n.id ? "800" : "500",
                color: tab === n.id ? C.green : C.muted,
                textAlign: "center",
              })}
              {tab === n.id && (
                <View
                  style={{
                    height: 3,
                    width: 18,
                    backgroundColor: C.green,
                    borderRadius: 4,
                  }}
                />
              )}
            </Pressable>
          ))}
        </View>
      </View>
      <Sheet
        closeLabel={t("close")}
        open={sheet === "bank"}
        title={t(form.id ? "manage" : "add")}
        onClose={() => setSheet(null)}
      >
        {txt(t("choose"), S.label)}
        <View style={{ gap: 7 }}>
          {BANKS.map((b) => (
            <Pressable
              key={b.id}
              accessibilityRole="radio"
              accessibilityState={{ checked: form.bank === b.id }}
              onPress={() => setForm((f) => ({ ...f, bank: b.id }))}
              style={[
                S.row,
                {
                  borderRadius: 13,
                  padding: 10,
                  backgroundColor: form.bank === b.id ? C.mint : C.white,
                  borderWidth: 1,
                  borderColor: C.line,
                },
              ]}
            >
              <Mark bank={b.id} />
              <View style={{ flex: 1 }}>
                {txt(b.name, S.label)}
                {txt(t(b.type), S.muted)}
              </View>
              {form.bank === b.id && icon("checkmark-circle", 22)}
            </Pressable>
          ))}
        </View>
        <Field
          label={t("nickname")}
          value={form.nickname}
          onChangeText={(v) => setForm((f) => ({ ...f, nickname: v }))}
          maxLength={50}
        />
        <Field
          label={t("last4")}
          value={form.last4}
          onChangeText={(v) =>
            setForm((f) => ({ ...f, last4: v.replace(/\D/g, "") }))
          }
          keyboardType="number-pad"
          maxLength={4}
        />
        {txt(t("accountHint"), S.muted)}
        <ErrorText value={error} />
        <Button title={t("save")} disabled={busy} onPress={saveAccount} />
        {form.id && (
          <Button
            title={t("remove")}
            secondary
            disabled={busy}
            onPress={() => {
              setError("");
              setSheet("removeAccount");
            }}
          />
        )}
      </Sheet>
      <Sheet
        closeLabel={t("close")}
        open={sheet === "detail" && !!selected}
        title={t("detail")}
        onClose={() => setSheet(null)}
      >
        {selected && (
          <>
            <View
              style={[S.card, { alignItems: "center", paddingVertical: 24 }]}
            >
              <Mark bank={selected.bank} size={64} />
              {txt(`${formatMoney(selected.amountMinor)} ETB`, S.h1)}
              {txt(bankFor(selected.bank).name, S.label)}
              <Tag
                title={t(
                  selected.status === "demo" ? "sample" : selected.status,
                )}
                kind={selected.status}
              />
              {txt(
                t(
                  selected.status === "verified"
                    ? "verifiedHint"
                    : selected.status === "demo"
                      ? "sampleWarning"
                      : "smsWarning",
                ),
                [S.muted, { textAlign: "center" }],
              )}
            </View>
            <View style={S.card}>
              {txt(t("reference"), S.muted)}
              {txt(selected.reference, S.label)}
              <View style={S.line} />
              {txt(t("time"), S.muted)}
              {txt(
                new Date(selected.at).toLocaleString(
                  languages.find((l) => l.id === settings.language)?.locale,
                  { timeZone: "Africa/Addis_Ababa" },
                ),
                S.body,
              )}
            </View>
            <Button
              title={t("repeat")}
              name="volume-high-outline"
              onPress={() => say(selected, true)}
            />
          </>
        )}
      </Sheet>
      <Sheet
        closeLabel={t("close")}
        open={sheet === "name"}
        title={t("name")}
        onClose={() => setSheet(null)}
      >
        <Field
          label={t("name")}
          value={form.name}
          maxLength={60}
          onChangeText={(v) => setForm((f) => ({ ...f, name: v }))}
        />
        <ErrorText value={error} />
        <Button
          title={t("save")}
          disabled={busy}
          onPress={() =>
            run(async () => {
              const name = form.name?.trim() || "";
              if (!name) {
                setError(t("invalidName"));
                return;
              }
              if (mode === "live")
                await request("/v1/me", {
                  token,
                  method: "PATCH",
                  body: { name },
                });
              setProfile((p) => ({ ...p, name }));
              setSheet(null);
            })
          }
        />
      </Sheet>

      <Sheet
        closeLabel={t("close")}
        open={sheet === "sample"}
        title={t("newPayment")}
        onClose={() => setSheet(null)}
      >
        {txt(t("sampleIntro"), S.muted)}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {BANKS.map((bank) => (
            <Chip
              key={bank.id}
              label={bank.short}
              active={form.bank === bank.id}
              onPress={() => setForm((value) => ({ ...value, bank: bank.id }))}
            />
          ))}
        </View>
        <Field
          label={t("sampleAmount")}
          value={form.amount}
          onChangeText={(value) =>
            setForm((previous) => ({ ...previous, amount: value }))
          }
          keyboardType="decimal-pad"
          maxLength={12}
          placeholder="250.00"
        />
        <Tag title={t("sample")} />
        {txt(t("sampleWarning"), S.muted)}
        <ErrorText value={error} />
        <Button
          title={t("createSample")}
          name="volume-high-outline"
          onPress={sample}
        />
      </Sheet>
      <Sheet
        closeLabel={t("close")}
        open={sheet === "quiet"}
        title={t("setHours")}
        onClose={() => setSheet(null)}
      >
        {txt(t("quietHint"), S.muted)}
        <Field
          label={t("start")}
          value={form.quietStart}
          onChangeText={(value) =>
            setForm((previous) => ({ ...previous, quietStart: value }))
          }
          placeholder="22:00"
          maxLength={5}
        />
        <Field
          label={t("end")}
          value={form.quietEnd}
          onChangeText={(value) =>
            setForm((previous) => ({ ...previous, quietEnd: value }))
          }
          placeholder="06:00"
          maxLength={5}
        />
        <ErrorText value={error} />
        <Button title={t("save")} onPress={saveHours} />
      </Sheet>
      <Sheet
        closeLabel={t("close")}
        open={sheet === "removeAccount"}
        title={t("removeAccount")}
        onClose={() => setSheet(null)}
      >
        <View style={S.row}>
          <Mark bank={form.bank} />
          <View style={{ flex: 1 }}>
            {txt(form.nickname, S.label)}
            {txt(`•••• ${form.last4}`, S.muted)}
          </View>
        </View>
        {txt(t("removeAccountHint"), S.body)}
        <ErrorText value={error} />
        <Button
          title={t("remove")}
          disabled={busy}
          onPress={() => removeAccount(form)}
        />
        <Button
          title={t("cancel")}
          secondary
          disabled={busy}
          onPress={() => setSheet("bank")}
        />
      </Sheet>
      <Sheet
        closeLabel={t("close")}
        open={sheet === "sessions"}
        title={t("sessions")}
        onClose={() => setSheet(null)}
      >
        {txt(t("sessionsHint"), S.muted)}
        {sessions.length
          ? sessions.map((session) => (
              <View key={session.id} style={S.card}>
                {txt(
                  session.current
                    ? t("currentDevice")
                    : session.deviceLabel || t("account"),
                  S.h2,
                )}
                {txt(
                  `${t("lastUsed")}: ${new Date(session.lastSeenAt).toLocaleString(languages.find((l) => l.id === settings.language)?.locale, { timeZone: "Africa/Addis_Ababa" })}`,
                  S.muted,
                )}
                {txt(
                  `${t("expires")}: ${new Date(session.expiresAt).toLocaleString(languages.find((l) => l.id === settings.language)?.locale, { timeZone: "Africa/Addis_Ababa" })}`,
                  S.muted,
                )}
                <Button
                  title={t("revokeSession")}
                  secondary
                  onPress={() => {
                    setForm(session);
                    setError("");
                    setSheet("revokeSession");
                  }}
                />
              </View>
            ))
          : txt(t("noSessions"), S.muted)}
        <ErrorText value={error} />
      </Sheet>
      <Sheet
        closeLabel={t("close")}
        open={sheet === "revokeSession"}
        title={t("revokeSessionTitle")}
        onClose={() => setSheet(null)}
      >
        {txt(t("revokeSessionHint"), S.body)}
        <ErrorText value={error} />
        <Button
          title={t("confirm")}
          disabled={busy}
          onPress={() =>
            run(async () => {
              await paymentService.revokeSession(form.id);
              setSheet(form.current ? null : "sessions");
            })
          }
        />
        <Button
          title={t("cancel")}
          secondary
          disabled={busy}
          onPress={() => setSheet("sessions")}
        />
      </Sheet>
      <Sheet
        closeLabel={t("close")}
        open={sheet === "stopAlerts"}
        title={t("stopDeviceAlerts")}
        onClose={() => setSheet(null)}
      >
        {txt(t("stopAlertsHint"), S.body)}
        <ErrorText value={error} />
        <Button
          title={t("confirm")}
          disabled={busy}
          onPress={() =>
            run(async () => {
              await paymentService.removeNotifications();
              setSheet(null);
            })
          }
        />
        <Button
          title={t("cancel")}
          secondary
          disabled={busy}
          onPress={() => setSheet(null)}
        />
      </Sheet>
      <Sheet
        closeLabel={t("close")}
        open={sheet === "delete"}
        title={t(mode === "demo" ? "deleteLocal" : "delete")}
        onClose={() => setSheet(null)}
      >
        {txt(t(mode === "demo" ? "deleteDemo" : "deleteAsk"), S.body)}
        <ErrorText value={error} />
        <Button
          title={t("confirm")}
          disabled={busy}
          onPress={() => run(() => signOut(true))}
        />
        <Button title={t("cancel")} secondary onPress={() => setSheet(null)} />
      </Sheet>
    </SafeAreaView>
  );
}
export default function App() {
  return (
    <SafeAreaProvider>
      <AppMain />
    </SafeAreaProvider>
  );
}
