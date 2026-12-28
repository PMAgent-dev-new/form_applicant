'use client';

import Image from '@/app/components/AppImage';

import FormCard from './FormCard';
import FingerHint, { FINGER_HINT_RIGHT_OF_TARGET } from './FingerHint';
import PersonNameFields from './PersonNameFields';
import StepProgressBar from './StepProgressBar';
import { useNameCardLeaveTracking } from '../hooks/useNameCardLeaveTracking';
import type { FormData, FormErrors, JobCountResult } from '../types';

type NameInputCardProps = {
  stepImageSrc?: string;
  formData: FormData;
  errors: FormErrors;
  jobResult: JobCountResult;
  showJobCount: boolean;
  onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  onBlur: (event: React.FocusEvent<HTMLInputElement>) => void;
  onPrevious: () => void;
  onNext: () => void;
  isActive: boolean;
  progress?: {
    currentStep: number;
    totalSteps: number;
  };
};

export default function NameInputCard({
  stepImageSrc,
  formData,
  errors,
  jobResult,
  showJobCount,
  onChange,
  onBlur,
  onPrevious,
  onNext,
  isActive,
  progress,
}: NameInputCardProps) {
  useNameCardLeaveTracking(isActive, formData);

  const isLastNameFilled = formData.lastName.trim().length > 0;
  const isFirstNameFilled = formData.firstName.trim().length > 0;
  const isLastNameKanaFilled = formData.lastNameKana.trim().length > 0;
  const isFirstNameKanaFilled = formData.firstNameKana.trim().length > 0;

  const firstIncompleteField = (() => {
    if (!isLastNameFilled) {
      return 'lastName';
    }
    if (!isFirstNameFilled) {
      return 'firstName';
    }
    if (!isLastNameKanaFilled) {
      return 'lastNameKana';
    }
    if (!isFirstNameKanaFilled) {
      return 'firstNameKana';
    }
    return null;
  })();

  const isNextEnabled = isLastNameFilled && isFirstNameFilled && isLastNameKanaFilled && isFirstNameKanaFilled
    && !errors.lastName && !errors.firstName && !errors.fullName
    && !errors.lastNameKana && !errors.firstNameKana && !errors.fullNameKana;

  const primaryArea = jobResult.prefectureName?.trim() || jobResult.searchArea?.trim();
  const displayAreaName = primaryArea || 'ご希望のエリア';
  const isJobCountAvailable = typeof jobResult.jobCount === 'number';
  const isPositiveJobCount = Boolean(jobResult.jobCount && jobResult.jobCount > 0);

  return (
    <FormCard isActive={isActive} className="pb-6 mt-10 compact:mt-0">
      {progress ? (
        <StepProgressBar currentStep={progress.currentStep} totalSteps={progress.totalSteps} />
      ) : stepImageSrc ? (
        <Image className="w-full mb-4 compact:mb-2 tight:mx-auto tight:h-7 tight:w-auto" src={stepImageSrc} alt="Step" width={300} height={50} />
      ) : null}

      {showJobCount && (
        <div className="text-center mb-6 compact:mb-4 tight:mb-2">
          {jobResult.isLoading ? (
            <div className="flex items-center justify-center text-[#2C32FF]">
              <div className="mr-2 h-4 w-4 animate-bounce rounded-full bg-[#2C32FF]" />
              <span className="text-sm font-semibold">求人件数を確認中...</span>
            </div>
          ) : jobResult.error ? (
            // 件数取得に失敗しても応募導線を止めない。エラー文言は見せず前向きな案内に差し替える
            <div className="space-y-1 text-[#2C32FF]">
              <p className="text-xl font-bold">{displayAreaName}のおすすめ求人をご紹介できます！</p>
              <p className="text-base font-semibold text-gray-900">すぐにご案内できます！</p>
            </div>
          ) : isJobCountAvailable ? (
            <div className="space-y-2 tight:space-y-0.5 text-[#2C32FF]">
              <p className="text-xs font-semibold tracking-wide text-[#7A83FF]">
                {jobResult.searchMethod === 'postal_code' ? '郵便番号からの検索結果' : '都道府県での検索結果'}
              </p>
              <p className="text-2xl font-bold tight:text-xl">
                <span>{displayAreaName}の求人</span>
                <span className="ml-2 text-3xl leading-none tight:text-2xl">{jobResult.jobCount}</span>
                <span className="ml-1 text-base">件</span>
              </p>
              <p className={`text-base font-semibold ${isPositiveJobCount ? 'text-gray-900' : 'text-gray-600'}`}>
                {isPositiveJobCount ? 'すぐにご案内できます！' : '現在ご案内できる求人が見つかりませんでした。'}
              </p>
            </div>
          ) : (
            <p className="text-sm text-gray-600">郵便番号を入力するか地域を選択して求人件数を表示してください</p>
          )}
        </div>
      )}

      <PersonNameFields
        formData={formData}
        errors={errors}
        hintTarget={firstIncompleteField === 'lastName' || firstIncompleteField === 'firstName' ? firstIncompleteField : null}
        onChange={onChange}
        onBlur={onBlur}
        compact
      />

      <PersonNameFields
        kind="kana"
        formData={formData}
        errors={errors}
        hintTarget={firstIncompleteField === 'lastNameKana' || firstIncompleteField === 'firstNameKana' ? firstIncompleteField : null}
        onChange={onChange}
        compact
      />

      <div className="flex justify-around items-center">
        <button type="button" className="py-2 text-sm font-bold cursor-pointer text-gray-800 mb-0" onClick={onPrevious}>
          ＜ 戻る
        </button>
        <div className="relative ml-auto flex w-[70%] max-w-[320px] items-center justify-end">
          <button
            type="button"
            className={`w-full rounded-md py-3 px-12 text-base font-bold text-white ${!isNextEnabled ? 'bg-gray-400 cursor-not-allowed' : 'bg-[#ff702a] cursor-pointer'}`}
            disabled={!isNextEnabled}
            onClick={onNext}
          >
            次へ
          </button>
          <FingerHint isVisible={isNextEnabled} size={44} className={FINGER_HINT_RIGHT_OF_TARGET} />
        </div>
      </div>
    </FormCard>
  );
}
