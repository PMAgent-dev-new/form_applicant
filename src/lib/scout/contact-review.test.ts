import { expect, it } from "vitest";
import { validateContactReview } from "./contact-review";

it("keeps the existing introduction confirmation mandatory", () => {
  expect(() => validateContactReview({})).toThrow();
  expect(() => validateContactReview({ inquiryConfirmed: true })).toThrow();
  expect(validateContactReview({ conditionsConfirmed: true })).toEqual({
    contactPurpose: "introduction", conditionsConfirmed: true, inquiryConfirmed: false,
  });
});

it("requires a separate inquiry confirmation and refuses conflicting declarations", () => {
  expect(() => validateContactReview({ contactPurpose: "condition_inquiry" })).toThrow();
  expect(() => validateContactReview({
    contactPurpose: "condition_inquiry", inquiryConfirmed: true, conditionsConfirmed: true,
  })).toThrow();
  expect(() => validateContactReview({ contactPurpose: "other", conditionsConfirmed: true })).toThrow();
  expect(validateContactReview({ contactPurpose: "condition_inquiry", inquiryConfirmed: true })).toEqual({
    contactPurpose: "condition_inquiry", conditionsConfirmed: false, inquiryConfirmed: true,
  });
});
