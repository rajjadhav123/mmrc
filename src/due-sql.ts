// What a person owes the canteen is worked out from each order (alias o), so a cancelled, rejected or
// refunded order stops being owed with no extra step.
export const CHARGED_ORDER = `o.status IN ('PAID','PLACED','ACCEPTED','READY','OUT_FOR_DELIVERY','DELIVERED','APPROVED','AUTO_APPROVED')`;
export const PAYS = `(CASE WHEN ${CHARGED_ORDER} THEN o.due_paise ELSE 0 END)`; // the person's own share that still stands
export const OWED = `greatest(${PAYS} - o.due_paid_paise, 0)`;
export const TO_RETURN = `greatest(o.due_paid_paise - ${PAYS}, 0)`; // paid, then the order was cancelled or reduced
