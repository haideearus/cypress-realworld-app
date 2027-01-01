import {
  Transaction,
  User,
  TransactionRequestStatus,
  NotificationType,
  PaymentNotificationStatus,
  TransactionResponseItem,
  TransactionQueryPayload,
  TransactionDateRangePayload,
  TransactionAmountRangePayload,
  LikeNotification,
  CommentNotification,
  ValuePiece,
} from "../models";
import { faker } from "@faker-js/faker";
import { dinero, toDecimal, add, subtract, isPositive, toSnapshot, USD } from "dinero.js";
import {
  flow,
  get,
  isEmpty,
  negate,
  curry,
  isEqual,
  join,
  pick,
  has,
  find,
  omit,
  map,
  drop,
  slice,
  concat,
} from "lodash/fp";
import { parseISO } from "date-fns";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";

const timezone = "UTC";

export const isRequestTransaction = (transaction: Transaction) =>
  flow(get("requestStatus"), negate(isEmpty))(transaction);

/* istanbul ignore next */
export const isPendingRequestTransaction = (transaction: Transaction) =>
  flow(get("requestStatus"), isEqual(TransactionRequestStatus.pending))(transaction);

/* istanbul ignore next */
export const isAcceptedRequestTransaction = (transaction: Transaction) =>
  flow(get("requestStatus"), isEqual(TransactionRequestStatus.accepted))(transaction);

/* istanbul ignore next */
export const isRejectedRequestTransaction = (transaction: Transaction) =>
  flow(get("requestStatus"), isEqual(TransactionRequestStatus.rejected))(transaction);

export const isPayment = negate(isRequestTransaction);

/* istanbul ignore next */
export const getFakeAmount = (min: number = 1000, max: number = 50000) =>
  parseInt(faker.finance.amount({ min, max }), 10);

/* istanbul ignore next */
export const formatAmount = (amount: number) =>
  toDecimal(dinero({ amount, currency: USD }), ({ value }) =>
    Number(value).toLocaleString("en-US", { style: "currency", currency: "USD" })
  );

/* istanbul ignore next */
export const formatAmountSlider = (amount: number) => {
  // Whole-dollar amounts stay compact ($20); amounts with real fractional
  // cents must keep both decimal digits ($20.07) so the visible label
  // matches the accessible value text instead of truncating the cents away.
  const hasCents = amount % 100 !== 0;
  return toDecimal(dinero({ amount, currency: USD }), ({ value }) =>
    Number(value).toLocaleString("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: hasCents ? 2 : 0,
      maximumFractionDigits: hasCents ? 2 : 0,
    })
  );
};

export const payAppDifference = curry((sender: User, transaction: Transaction) =>
  subtract(
    dinero({ amount: get("balance", sender) as number, currency: USD }),
    dinero({ amount: get("amount", transaction) as number, currency: USD })
  )
);

export const payAppAddition = curry((sender: User, transaction: Transaction) =>
  add(
    dinero({ amount: get("balance", sender) as number, currency: USD }),
    dinero({ amount: get("amount", transaction) as number, currency: USD })
  )
);

export const getChargeAmount = (sender: User, transaction: Transaction) =>
  Math.abs(toSnapshot(payAppDifference(sender, transaction)).amount);

export const getTransferAmount = curry((sender: User, transaction: Transaction) =>
  Math.abs(toSnapshot(payAppDifference(sender, transaction)).amount)
);

export const getPayAppCreditedAmount = (receiver: User, transaction: Transaction) =>
  Math.abs(toSnapshot(payAppAddition(receiver, transaction)).amount);

export const hasSufficientFunds = (sender: User, transaction: Transaction) =>
  isPositive(payAppDifference(sender, transaction));

/* istanbul ignore next */
export const receiverIsCurrentUser = (currentUser: User, transaction: Transaction) => {
  const userId = get("id", currentUser);
  const receiverId = get("receiverId", transaction);

  return (
    typeof userId === "string" &&
    typeof receiverId === "string" &&
    userId.trim().length > 0 &&
    receiverId.trim().length > 0 &&
    isEqual(userId, receiverId)
  );
};

export const formatFullName = (user: User) =>
  [user.firstName, user.lastName]
    .map((namePart) => (namePart ?? "").trim())
    .filter((namePart) => namePart.length > 0)
    .join(" ");

export const isCommentNotification = (
  notification: NotificationType
): notification is CommentNotification => has("commentId")(notification);

export const isLikeNotification = (
  notification: NotificationType
): notification is LikeNotification => has("likeId")(notification);

export const isPaymentNotification = (notification: NotificationType) =>
  has("status")(notification);

/* istanbul ignore next */
export const isPaymentRequestedNotification = (notification: NotificationType) =>
  flow(get("status"), isEqual(PaymentNotificationStatus.requested))(notification);

/* istanbul ignore next */
export const isPaymentReceivedNotification = (notification: NotificationType) =>
  flow(get("status"), isEqual(PaymentNotificationStatus.received))(notification);

/* istanbul ignore next */
export const currentUserLikesTransaction = (
  currentUser: User,
  transaction: TransactionResponseItem
) =>
  flow(
    find((like) => flow(get("userId"), isEqual(get("id", currentUser)))(like)),
    negate(isEmpty)
  )(transaction.likes);

export const hasDateQueryFields = (query: TransactionQueryPayload | TransactionDateRangePayload) =>
  has("dateRangeStart", query) && has("dateRangeEnd", query);

export const getDateQueryFields = (query: TransactionDateRangePayload) =>
  pick(["dateRangeStart", "dateRangeEnd"], query);

export const omitDateQueryFields = (query: TransactionQueryPayload) =>
  omit(["dateRangeStart", "dateRangeEnd"], query);

export const hasAmountQueryFields = (
  query: TransactionQueryPayload | TransactionAmountRangePayload
) => has("amountMin", query) && has("amountMax", query);

export const getAmountQueryFields = (query: TransactionAmountRangePayload) =>
  pick(["amountMin", "amountMax"], query);

export const omitAmountQueryFields = (query: TransactionQueryPayload) =>
  omit(["amountMin", "amountMax"], query);

/* istanbul ignore next */
export const hasPaginationQueryFields = (
  query: TransactionQueryPayload | TransactionAmountRangePayload
) => has("page", query) && has("limit", query);

export const omitPaginationQueryFields = (query: TransactionQueryPayload) =>
  omit(["page", "limit"], query);

/* istanbul ignore next */
export const getQueryWithoutDateFields = (query: TransactionQueryPayload) =>
  query && hasDateQueryFields(query) ? omitDateQueryFields(query) : query;

/* istanbul ignore next */
export const getQueryWithoutAmountFields = (query: TransactionQueryPayload) =>
  query && hasAmountQueryFields(query) ? omitAmountQueryFields(query) : query;

export const getQueryWithoutFilterFields = (query: TransactionQueryPayload) =>
  flow(omitAmountQueryFields, omitDateQueryFields, omitPaginationQueryFields)(query);

const amountSliderScale = 1000;

// Correct for binary floating-point noise (e.g. 2.007 * 1000 === 2007.0000000000002)
// before rounding up, so exact slider steps round-trip to their original cent value
// while real fractional cents (e.g. 1.0001) still round up as expected.
const floatingPointNoiseDigits = 8;

export const padAmountWithZeros = (number: number) => {
  const scaled = number * amountSliderScale;
  const corrected =
    Math.round(scaled * 10 ** floatingPointNoiseDigits) / 10 ** floatingPointNoiseDigits;
  return Math.ceil(corrected);
};

export const amountToSliderValue = (cents: number) => cents / amountSliderScale;

/* istanbul ignore next */
export const amountRangeValueText = (value: number) =>
  flow(padAmountWithZeros, formatAmount)(value);

/* istanbul ignore next */
export const amountRangeValueTextLabel = (value: number) =>
  /* istanbul ignore next */
  flow(padAmountWithZeros, formatAmountSlider)(value);

/* istanbul ignore next */
export const formatAmountRangeValues = (amountRangeValues: number[]) =>
  /* istanbul ignore next */
  flow(map(padAmountWithZeros), map(formatAmountSlider), join(" - "))(amountRangeValues);

// Must be the same combined list on every page, or pagination offsets drift.
export const getPublicTransactionsFeed = (contactsTransactions: any[], publicTransactions: any[]) =>
  concat(slice(0, 5, contactsTransactions), publicTransactions);

export const getPaginatedItems = (page: number, limit: number, items: any) => {
  const offset = (page - 1) * limit;
  const pagedItems = drop(offset, items).slice(0, limit);

  return {
    totalPages: Math.ceil(items.length / limit),
    data: pagedItems,
  };
};

const getDateParts = (isoString: string) => {
  const date = parseISO(isoString);
  const day = Number(formatInTimeZone(date, timezone, "d"));
  const month = Number(formatInTimeZone(date, timezone, "M")) - 1;
  const year = Number(formatInTimeZone(date, timezone, "y"));
  const hour = Number(formatInTimeZone(date, timezone, "H"));
  const minute = Number(formatInTimeZone(date, timezone, "m"));
  const second = Number(formatInTimeZone(date, timezone, "s"));
  const ms = Number(formatInTimeZone(date, timezone, "SSS"));
  return { day, month, year, hour, minute, second, ms };
};

export function isoStringToLocalMidnightStart(isoString: string) {
  const { year, month, day } = getDateParts(isoString);
  return new Date(year, month, day, 0, 0, 0, 0);
}

export function isoStringToLocalMidnightEnd(isoString: string) {
  const { year, month, day } = getDateParts(isoString);
  return new Date(year, month, day, 23, 59, 59, 999);
}

export function isoStringToLocalDateFull(isoString: string): Date {
  const { year, month, day, hour, minute, second, ms = 0 } = getDateParts(isoString);
  return new Date(year, month, day, hour, minute, second, ms);
}

export function localDateToIsoString(date: Date): string {
  return fromZonedTime(date, timezone).toISOString();
}

export function localDateToUTCISOString(localDate: ValuePiece) {
  if (!(localDate instanceof Date)) return new Date().toISOString();
  const utcDate = new Date(
    Date.UTC(
      localDate.getFullYear(),
      localDate.getMonth(),
      localDate.getDate(),
      localDate.getHours(),
      localDate.getMinutes(),
      localDate.getSeconds(),
      localDate.getMilliseconds()
    )
  );
  return utcDate.toISOString();
}

// Custom UTC functions per:
// https://github.com/date-fns/date-fns/issues/376#issuecomment-544274031
// not used in application code
/* istanbul ignore next */
export const startOfDayUTC = (date: Date): Date => {
  if (!(date instanceof Date)) date = new Date();
  const utcDate = new Date(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0)
  );

  return utcDate;
};
// not used in application code
/* istanbul ignore next */
export const endOfDayUTC = (date: Date): Date => {
  if (!(date instanceof Date)) date = new Date();
  const utcDate = new Date(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999)
  );

  return utcDate;
};
