"use strict";

module.exports = {
  title: "Keep the amount filter accurate to the cent when restoring a saved range",
  body: "## Problem\n\nThe transaction amount filter can display a different cent value after restoring a saved bound. With 2,007 cents, the slider value is 2.007. Converting that value back yields 2,008 cents and the accessible value text says $20.08. The expected text is $20.07.\n\nReproduced on main at 731e679d with Node 22.20.0 using the actual helpers in src/utils/transactionUtils.ts. In the 0 to 100,000 cent range, 731 integer values changed by one cent after a round trip.\n\n## Acceptance\n\n- For any integer cent value from 0 to 100,000 inclusive, padAmountWithZeros(amountToSliderValue(cents)) returns the original cents.\n- amountRangeValueText(amountToSliderValue(2007)) returns $20.07. Keep whole slider steps unchanged and preserve upward rounding for real fractional cents, including padAmountWithZeros(1.0001) returning 1001.\n- Add a focused Vitest regression in src/utils/__tests__/amountRangePrecision.test.ts. Restrict the implementation to the slider conversion in src/utils/transactionUtils.ts. Keep payment, balance and transfer calculations unchanged.\n\nThis is the bounded app exercise for #417. Use a disposable checkout and synthetic values. No deployment.",
  number: 418,
  policyId: "bf323cd2965fe13b72ebb3060c2c1f82a78f1b24e092f5f9b0b26627181f7721",
};
