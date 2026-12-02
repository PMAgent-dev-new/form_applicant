import { ScoutError } from "./config";

export type ContactPurpose = "introduction" | "condition_inquiry";
export type ContactReview = {
  contactPurpose: ContactPurpose;
  conditionsConfirmed: boolean;
  inquiryConfirmed: boolean;
};

// 連絡の同意と求人への適合確認は別。確認案内を適合確認済みとして保存しない。
export function validateContactReview(input: Record<string, unknown>): ContactReview {
  if (input.contactPurpose === "condition_inquiry") {
    if (input.inquiryConfirmed !== true || input.conditionsConfirmed === true)
      throw new ScoutError("募集・紹介可否と対応状況、条件確認の案内文を確認してください", 400);
    return {
      contactPurpose: "condition_inquiry",
      conditionsConfirmed: false,
      inquiryConfirmed: true,
    };
  }
  if (input.contactPurpose !== undefined && input.contactPurpose !== "introduction")
    throw new ScoutError("連絡の目的を選択してください", 400);
  if (input.conditionsConfirmed !== true)
    throw new ScoutError("募集・紹介可否と対象者全員の条件・他担当の対応状況を確認してください", 400);
  return {
    contactPurpose: "introduction",
    conditionsConfirmed: true,
    inquiryConfirmed: false,
  };
}
