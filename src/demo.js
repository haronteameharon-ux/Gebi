// These records are synthetic; no sample is ever marked as a verified payment.
export function demoTransactions() {
  const now = new Date();
  const fixtures = [
    { bank: "cbe", amountMinor: 120000, days: 0, minutes: 12 },
    { bank: "telebirr", amountMinor: 50000, days: 0, minutes: 24 },
    { bank: "awash", amountMinor: 75000, days: 0, minutes: 40 },
    { bank: "telebirr", amountMinor: 180000, days: 1, minutes: 5 },
    { bank: "cbe", amountMinor: 325000, days: 2, minutes: 10 },
    { bank: "awash", amountMinor: 95000, days: 3, minutes: 10 },
    { bank: "cbe", amountMinor: 210000, days: 4, minutes: 10 },
    { bank: "telebirr", amountMinor: 140000, days: 5, minutes: 10 },
    { bank: "cbe", amountMinor: 275000, days: 6, minutes: 10 },
  ];
  return fixtures.map(({ days, minutes, ...payment }, i) => {
    const date = new Date(now);
    date.setDate(date.getDate() - days);
    if (days === 0) {
      // Keep today's fixtures on today's date, including near midnight.
      date.setTime(
        Math.max(
          new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(),
          now.getTime() - minutes * 60000,
        ),
      );
    } else {
      date.setHours(11, minutes, 0, 0);
    }
    return {
      ...payment,
      id: `sample-${i}`,
      reference: `SAMPLE-${100 + i}`,
      status: "demo",
      at: date.toISOString(),
    };
  });
}

export const demoAccounts = [
  {
    id: "demo-cbe",
    bank: "cbe",
    nickname: "Main account",
    last4: "1234",
    linked: false,
  },
  {
    id: "demo-tele",
    bank: "telebirr",
    nickname: "Wallet",
    last4: "5678",
    linked: false,
  },
];

export const defaults = {
  language: "en",
  voiceLanguage: "en",
  voice: true,
  quiet: false,
  quietStart: "22:00",
  quietEnd: "06:00",
  hideAmount: true,
  notifications: false,
  sms: false,
  timeZone: "Africa/Addis_Ababa",
};
