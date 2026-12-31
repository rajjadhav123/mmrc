// All screen text used by support staff and the counter lives here (Hindi and Marathi need a native-speaker check).
const en = {
  signIn: 'Sign in', microsoft: 'Sign in with Microsoft', userId: 'User ID', password: 'Password', activation: 'Activation code',
  staffCode: 'Staff code', codeOnSlip: 'Code printed on your slip', choosePin: 'Choose a 4-digit PIN', confirmPin: 'Type the PIN again', activate: 'Start',
  enterPin: 'Enter your PIN', pinMismatch: 'The two PINs do not match.', home: 'Home', orders: 'Orders', requests: 'Requests', profile: 'Profile', signOut: 'Sign out',
  food: 'Food', tea: 'Tea / Coffee', mixed: 'Mixed', balance: 'Balance', onHold: 'on hold', newTokens: 'New tokens on', daysLeft: 'days left',
  scanPay: 'Scan & Pay', orderAhead: 'Order to cabin or for pickup', repeat: 'Repeat last order', scanTitle: 'Scan the counter QR', typeCode: 'Or type the 6-letter code under the QR',
  continue: 'Continue', pay: 'Pay', total: 'Total', done: 'Done', back: 'Back', notInPlan: 'Not in your plan', paid: 'PAID', served: 'SERVED',
  notPaid: 'NOT PAID', waiting: 'WAITING FOR HR APPROVAL', doNotServe: 'Do not serve', serveFood: 'Serve the listed food', serveDrinks: 'Serve the listed drinks only',
  serveBoth: 'Each half lists its own items', largeOrder: 'Large order: serve only these items', old: 'Paid over {n} minutes ago', token: 'Token',
  offline: 'No connection. Payments need the office network.', elsewhere: 'Signed in on another device', notYou: 'If this was not you, tell HR.',
  addHome: 'Add this app to your phone’s home screen from the browser menu.', notifications: 'Turn on notifications', cabin: 'Cabin', save: 'Save',
  outstanding: 'Outstanding', payCanteen: 'You owe the canteen', waitingFor: '{n} waiting for the canteen', usedUp: 'Tokens used up. You can still order and pay the canteen yourself.',
  youPay: 'You pay {n} yourself (now or later)', order: 'Order', payNow: 'Pay now', payLater: 'Pay later', havePaid: 'I have paid', myCard: 'My Café Card',
  toPay: '{n} to pay the canteen', saysPaid: '{n} marked paid: canteen to check', ownPaid: '{n} paid to the canteen',
  fromWallets: 'From your wallets', stepPlaced: 'Placed', stepPreparing: 'Preparing', stepReady: 'Food ready', stepOnWay: 'Out for delivery', stepDelivered: 'Delivered', stepToCollect: 'Ready to collect', stepCollected: 'Collected',
};
export type Key = keyof typeof en;
const hi: Partial<typeof en> = {
  signIn: 'साइन इन करें', userId: 'यूज़र आईडी', password: 'पासवर्ड', activation: 'एक्टिवेशन कोड', staffCode: 'स्टाफ़ कोड', codeOnSlip: 'पर्ची पर छपा कोड',
  choosePin: '4 अंकों का PIN चुनें', confirmPin: 'PIN दोबारा लिखें', activate: 'शुरू करें', enterPin: 'अपना PIN डालें', pinMismatch: 'दोनों PIN एक जैसे नहीं हैं।',
  home: 'होम', orders: 'ऑर्डर', requests: 'अनुरोध', profile: 'प्रोफ़ाइल', signOut: 'साइन आउट', food: 'खाना', tea: 'चाय / कॉफ़ी', mixed: 'दोनों',
  balance: 'बाकी', onHold: 'रोका हुआ', newTokens: 'नए टोकन', daysLeft: 'दिन बाकी', scanPay: 'स्कैन करके भुगतान करें', orderAhead: 'केबिन में मँगाएँ या बाद में लें',
  repeat: 'पिछला ऑर्डर दोहराएँ', scanTitle: 'काउंटर का QR स्कैन करें', typeCode: 'या QR के नीचे लिखा 6 अक्षरों का कोड लिखें', continue: 'आगे', pay: 'भुगतान करें',
  total: 'कुल', done: 'हो गया', back: 'वापस', notInPlan: 'आपकी योजना में नहीं', paid: 'भुगतान हो गया', served: 'दे दिया', notPaid: 'भुगतान नहीं हुआ',
  waiting: 'HR की मंज़ूरी बाकी', doNotServe: 'सामान न दें', serveFood: 'सूची का खाना दें', serveDrinks: 'सिर्फ़ सूची के पेय दें', serveBoth: 'दोनों हिस्से देखें',
  largeOrder: 'बड़ा ऑर्डर: सिर्फ़ यही चीज़ें दें', old: '{n} मिनट से पुराना भुगतान', token: 'टोकन', offline: 'नेटवर्क नहीं है।', elsewhere: 'दूसरे फ़ोन पर साइन इन हुआ',
  notYou: 'अगर यह आपने नहीं किया, तो HR को बताएँ।', addHome: 'ब्राउज़र मेन्यू से ऐप को होम स्क्रीन पर जोड़ें।', notifications: 'सूचनाएँ चालू करें', cabin: 'केबिन', save: 'सेव करें',
  outstanding: 'बकाया', payCanteen: 'कैंटीन को देना है', waitingFor: '{n}: कैंटीन की पुष्टि बाकी', usedUp: 'टोकन खत्म। आप फिर भी ऑर्डर करके कैंटीन को पैसे दे सकते हैं।',
  youPay: '{n} आप खुद देंगे (अभी या बाद में)', order: 'ऑर्डर करें', payNow: 'अभी भुगतान करें', payLater: 'बाद में दें', havePaid: 'मैंने भुगतान कर दिया', myCard: 'मेरा कैफ़े कार्ड',
  toPay: 'कैंटीन को देना है: {n}', saysPaid: '{n} दिया बताया: कैंटीन जाँचेगी', ownPaid: 'कैंटीन को दिया: {n}',
  fromWallets: 'वॉलेट से', stepPlaced: 'ऑर्डर हुआ', stepPreparing: 'बन रहा है', stepReady: 'खाना तैयार', stepOnWay: 'रास्ते में', stepDelivered: 'पहुँच गया', stepToCollect: 'लेने के लिए तैयार', stepCollected: 'ले लिया',
};
const mr: Partial<typeof en> = {
  signIn: 'साइन इन करा', userId: 'यूजर आयडी', password: 'पासवर्ड', activation: 'अ‍ॅक्टिव्हेशन कोड', staffCode: 'स्टाफ कोड', codeOnSlip: 'स्लिपवर छापलेला कोड',
  choosePin: '४ अंकी PIN निवडा', confirmPin: 'PIN पुन्हा टाका', activate: 'सुरू करा', enterPin: 'तुमचा PIN टाका', pinMismatch: 'दोन्ही PIN जुळत नाहीत.',
  home: 'होम', orders: 'ऑर्डर', requests: 'विनंत्या', profile: 'प्रोफाइल', signOut: 'साइन आउट', food: 'जेवण', tea: 'चहा / कॉफी', mixed: 'दोन्ही',
  balance: 'शिल्लक', onHold: 'राखीव', newTokens: 'नवीन टोकन', daysLeft: 'दिवस बाकी', scanPay: 'स्कॅन करून पैसे द्या', orderAhead: 'केबिनमध्ये मागवा किंवा नंतर घ्या',
  repeat: 'मागील ऑर्डर पुन्हा', scanTitle: 'काउंटरचा QR स्कॅन करा', typeCode: 'किंवा QR खालचा ६ अक्षरी कोड टाका', continue: 'पुढे', pay: 'पैसे द्या',
  total: 'एकूण', done: 'झाले', back: 'मागे', notInPlan: 'तुमच्या योजनेत नाही', paid: 'पैसे मिळाले', served: 'दिले', notPaid: 'पैसे मिळाले नाहीत',
  waiting: 'HR मंजुरी बाकी', doNotServe: 'देऊ नका', serveFood: 'यादीतील जेवण द्या', serveDrinks: 'फक्त यादीतील पेय द्या', serveBoth: 'दोन्ही भाग पाहा',
  largeOrder: 'मोठी ऑर्डर: फक्त हेच पदार्थ द्या', old: '{n} मिनिटांपेक्षा जुने पेमेंट', token: 'टोकन', offline: 'नेटवर्क नाही.', elsewhere: 'दुसऱ्या फोनवर साइन इन झाले',
  notYou: 'हे तुम्ही केले नसेल तर HR ला सांगा.', addHome: 'ब्राउझर मेनूमधून अ‍ॅप होम स्क्रीनवर जोडा.', notifications: 'सूचना चालू करा', cabin: 'केबिन', save: 'सेव्ह करा',
  outstanding: 'थकबाकी', payCanteen: 'कॅन्टीनला द्यायचे आहे', waitingFor: '{n}: कॅन्टीनची खात्री बाकी', usedUp: 'टोकन संपले. तरीही तुम्ही ऑर्डर करून कॅन्टीनला पैसे देऊ शकता.',
  youPay: '{n} तुम्ही स्वतः द्याल (आता किंवा नंतर)', order: 'ऑर्डर करा', payNow: 'आता पैसे द्या', payLater: 'नंतर द्या', havePaid: 'मी पैसे दिले', myCard: 'माझे कॅफे कार्ड',
  toPay: 'कॅन्टीनला द्यायचे: {n}', saysPaid: '{n} दिल्याचे सांगितले: कॅन्टीन तपासेल', ownPaid: 'कॅन्टीनला दिले: {n}',
  fromWallets: 'वॉलेटमधून', stepPlaced: 'ऑर्डर दिली', stepPreparing: 'तयार होत आहे', stepReady: 'जेवण तयार', stepOnWay: 'वाटेत आहे', stepDelivered: 'पोहोचले', stepToCollect: 'घेण्यासाठी तयार', stepCollected: 'घेतले',
};
export type Lang = 'en' | 'hi' | 'mr';
let lang: Lang = ((): Lang => { try { return (localStorage.getItem('lang') as Lang) || 'en'; } catch { return 'en'; } })();
export const getLang = () => lang;
export function setLang(l: Lang) { lang = l; try { localStorage.setItem('lang', l); } catch { /* private mode */ } document.documentElement.lang = l; }
export const t = (key: Key, vars: Record<string, unknown> = {}) =>
  Object.entries(vars).reduce((s, [k, v]) => s.replace(`{${k}}`, String(v)), ({ en, hi, mr }[lang] as Partial<typeof en>)[key] ?? en[key]);

const r = (p?: number) => `₹${((p ?? 0) / 100).toLocaleString('en-IN')}`;
const MEASURE: Record<string, string> = { BEV_ORDER: 'in one payment', BEV_30MIN: 'within 30 minutes', BEV_DAY: 'in one day', BEV_CUPS: 'cups in one payment' };
const ERRORS: Record<string, string> = {
  OFFLINE: 'No connection. Check Wi-Fi and try again.', RATE_LIMITED: 'Too many tries. Wait a minute.', SERVER_ERROR: 'Something went wrong on the server. Try again.',
  SIGN_IN: 'Please sign in again.', SIGNED_IN_ELSEWHERE: 'Signed in on another device.', CHANGE_PASSWORD: 'Set a new password first.', FORBIDDEN: 'You are not allowed to do this.',
  NOT_FOUND: 'Not found. Refresh the page.', ALREADY_EXISTS: 'This already exists.', IN_USE: 'This is used elsewhere and cannot be changed.', CSRF: 'Refresh the page and try again.',
  TOO_LARGE: 'That file is too big.', LOGIN_FAILED: 'Wrong User ID or password. After 5 wrong tries, wait 15 minutes.', USE_MICROSOFT: 'Use “Sign in with Microsoft”.',
  BAD_CODE: 'Wrong or expired code. Ask HR for a new one.', HTTPS_REQUIRED: 'Open the app with https:// to sign in. Ask IT.', NOT_ACTIVE: 'This account is not active. Ask HR.',
  NOT_REGISTERED: 'You are not on HR’s list. Contact HR.', SIGN_IN_FAILED: 'Sign-in did not finish. Try again.', WRONG_PIN: 'Wrong PIN. After 5 wrong tries, wait 15 minutes.',
  PIN_LOCKED: 'PIN locked after 5 wrong tries. Wait 15 minutes.', PIN_NOT_SET: 'No PIN is set yet.', PIN_ALREADY_SET: 'A PIN is already set.',
  SIGN_IN_AGAIN: 'Type your current PIN, or sign out and sign in again to reset it.', WRONG_PASSWORD: 'The current password is wrong.', SAME_PASSWORD: 'Choose a different password.',
  NO_PASSWORD: 'This account has no password.', NO_COUNTER: 'No counter with this code.', SUSPENDED: 'This canteen is paused for now.', NOT_YET_LIVE: 'This QR is not active yet.',
  QR_REPLACED: 'This QR was replaced. Scan the new poster.', VENDOR_GONE: 'This vendor is no longer active. Please scan the new QR.', NO_VENDOR: 'No canteen vendor is active right now.',
  CLOSING: 'This contract is closing: no new verbal requests.', ITEM_GONE: 'An item just sold out. Check the menu again.', CATEGORY_MISMATCH: 'The order changed. Check the items and pay again.',
  NOT_IN_PLAN: 'Food is not part of your coupon plan.', NOT_RELEASED: 'This month’s tokens are not released yet. Ask HR.', KEY_REUSED: 'Please start the order again.',
  ALREADY_DECIDED: 'Already decided. Refresh to see the latest.', ALREADY_SERVED: 'This was already served.', NOT_COUNTER: 'This is not a counter payment.', NOT_CABIN: 'This is not a cabin order.',
  TOO_LATE: 'Only today’s payments can be voided.', PICKUP_LOCKED: 'Too many wrong codes. Wait 15 minutes.', WRONG_CODE: 'Wrong pickup code.', CONTRACT_CLOSED: 'This contract is closed.',
  OWN_ORDER: 'You cannot decide your own order. Ask another HR admin.', OWN_ACCOUNT: 'You cannot do this to your own account. Ask another HR admin.',
  CANNOT_NOTIFY: 'This person cannot be told about requests (no email or app). They must order in person.', AWAY: 'This person is marked away.',
  VERBAL_BLOCKED: 'This person does not allow verbal orders.', HELPER_NOT_LISTED: 'This person only allows their listed helpers.', BAD_CHANGE: 'You can only reduce or remove items.',
  NO_CHANGE: 'Nothing was changed.', USE_REJECT: 'To remove everything, use Reject.', DISPUTE_CLOSED: 'The time to report this is over.', ALREADY_DISPUTED: 'Already reported.',
  OVER_RESERVE: 'The amount cannot be more than what was held.', OVER_CHARGE: 'The amount cannot be more than what was taken.', PRICE_NEEDS_APPROVAL: 'HR must approve price changes. Change the item’s price first.',
  BAD_IMAGE: 'Use a JPG, PNG or WebP photo.', BAD_CARD: 'This is not a valid Café Card.', CARD_BLOCKED: 'This card is blocked. Ask HR for a new one.', REASON_REQUIRED: 'Give a reason.',
  CABIN_REQUIRED: 'Enter your cabin number.', BAD_DATES: 'Check the dates: the end must be in the future and after the start.', ALREADY_SCHEDULED: 'Another switch is already scheduled. Cancel it first.',
  ALREADY_LIVE: 'This vendor is already live.', WRONG_STATE: 'Not possible in the current state.', CONTRACT_OPEN: 'End the vendor’s contract first.',
  MONTH_NOT_OVER: 'A month can be closed only after it ends.', ALREADY_LOCKED: 'This month is already locked.', NOT_CLOSED: 'Close the month before locking it.',
  SODEXO_NO_FOOD: 'Sodexo / Pluxee holders get no food tokens.', HAS_HISTORY: 'This record has history, so it can only be archived.', BAD_FILE: 'Could not read the file. Use .xlsx or .csv.',
  BAD_HEADER: 'The first row must have at least “Employee code” and “Name”.', TOO_MANY_ROWS: 'At most 5,000 rows at a time.', BAD_PUSH_SERVICE: 'This browser’s notifications are not supported.',
  LAST_ADMIN: 'At least one admin must remain.', NOT_APPROVED: 'Not approved yet.',
  NOTHING_DUE: 'Nothing is left to do for these orders.', ALREADY_CLAIMED: 'Already marked paid. Waiting for the canteen.', ONE_CANTEEN: 'Pay one canteen at a time.',
  REF_USED: 'This UPI reference was already used.', NOT_UPI_QR: 'That picture is a QR code, but not a UPI payment QR.', NEEDS_UPI: 'The picture could not be read. Type the UPI ID and name as well.',
};
export function errorText(e: unknown): string {
  const err = e as { code?: string; detail?: Record<string, any>; message?: string };
  if (!err?.code) return err?.message ?? String(e);
  const d = err.detail ?? {};
  const wallet = t(d.category === 'BEVERAGE' ? 'tea' : 'food');
  if (err.code === 'INSUFFICIENT' && d.short) return `Not enough tokens: short by ${r(d.short)}. A helper’s order cannot be paid later, so the person must order themselves.`;
  if (err.code === 'DUE_CHANGED') return `Your tokens are not enough: you will pay ${r(d.due)} yourself. Tap again to agree.`;
  if (err.code === 'DUE_LIMIT') return `Outstanding is ${r(d.owed)} and the limit is ${r(d.limit)}. Pay the canteen first, then order.`;
  if (err.code === 'UPI_MISMATCH') return `The picture is for ${d.found}, not the UPI ID you typed.`;
  if (err.code === 'INSUFFICIENT') return d.needed ? `${wallet} ${t('balance').toLowerCase()} ${r(d.available)}, needed ${r(d.needed)}. Remove some ${wallet.toLowerCase()} items.` : 'Not enough balance.';
  if (err.code === 'PRICE_CHANGED') return `Prices changed. New total ${r(d.total)}. Check and pay again.`;
  if (err.code === 'LIMIT_BLOCKED') return `Tea/coffee limit: ${d.measure === 'BEV_CUPS' ? d.atLeast : r(d.atLeast)} or more ${MEASURE[d.measure] ?? ''}. Nothing was taken. For a meeting, order to your cabin.`;
  if (err.code === 'NOT_SERVING') return `${d.name} is not served at this time.`;
  if (err.code === 'QUANTITY_LIMIT') return `At most ${d.limit} of one item.`;
  if (err.code === 'REQUEST_TOO_BIG') return `A verbal request can be at most ${r(d.max)}.`;
  if (err.code === 'TOO_MANY_OPEN') return `This person already has ${d.max} open requests.`;
  if (err.code === 'TOO_MANY_TODAY') return `This person already had ${d.max} requests today.`;
  if (err.code === 'OPEN_ITEMS') return `Finish the ${d.open ?? ''} open orders and disputes of that month first.`;
  if (err.code === 'IMPORT_HAS_ERRORS') return 'Fix the rows with errors first.';
  if (err.code === 'BAD_INPUT') return d.message ? `Check ${d.field || 'the form'}: ${d.message}` : 'Check what you typed.';
  return ERRORS[err.code] ?? `Something went wrong (${err.code}).`;
}
