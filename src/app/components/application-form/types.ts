export type PeopleImageVariant = 'A' | 'B';

export type FormOrigin = 'coupang' | 'default' | 'bus' | 'mechanic' | 'mechanic_newgrad' | 'truck' | 'ud_manufacturing';

export type BirthDate = string;

export type JobTimingOption = 'asap' | 'no_plan' | 'browse_only' | 'within_3_months' | 'within_6_months' | 'within_1_year';

export type MechanicQualification =
  | 'level3'
  | 'level2'
  | 'level1'
  | 'inspector'
  | 'none';

// トラックLPの保有免許・資格（複数選択可。'none' は排他）
export type TruckLicense =
  | 'regular_at'
  | 'regular_mt'
  | 'semi_medium'
  | 'medium'
  | 'large'
  | 'towing'
  | 'forklift'
  | 'none';

export type DesiredIncomeOption = '300' | '400' | '500' | '600';

export type FormData = {
  jobIntent: JobTimingOption | '';
  jobTiming: JobTimingOption | '';
  desiredIncome: DesiredIncomeOption | '';
  birthDate: BirthDate;
  // 姓・名は2欄で受け、fullName は「姓 名」（半角スペース1つ）を入れる（lib/person-name.ts）。
  // 送信・Lark・メール・SMS・保管・CAPI は従来どおり fullName を使う。
  lastName: string;
  firstName: string;
  fullName: string;
  // ふりがなも「せい」「めい」の2欄で受け、fullNameKana は「せい めい」（半角スペース1つ）を入れる。
  // 送信先が使うのは従来どおり fullNameKana。
  lastNameKana: string;
  firstNameKana: string;
  fullNameKana: string;
  postalCode: string;
  prefectureId: string;
  municipalityId: string;
  phoneNumber: string;
  email: string;
  mechanicQualification: MechanicQualification | '';
  truckLicenses: TruckLicense[];
};

export type FormErrors = {
  jobIntent?: string;
  jobTiming?: string;
  desiredIncome?: string;
  birthDate?: string;
  lastName?: string;
  firstName?: string;
  fullName?: string;
  lastNameKana?: string;
  firstNameKana?: string;
  fullNameKana?: string;
  postalCode?: string;
  prefectureId?: string;
  municipalityId?: string;
  phoneNumber?: string;
  email?: string;
  mechanicQualification?: string;
  truckLicenses?: string;
};

export type JobCountResult = {
  jobCount: number | null;
  message: string;
  isLoading: boolean;
  error: string;
  searchMethod?: 'postal_code' | 'prefecture';
  searchArea?: string;
  prefectureName?: string;
  prefectureId?: string;
};
