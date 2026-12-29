export type NationPresetKey = "economy" | "democracy" | "nation" | "full_simulation";

export type InstitutionBranch =
  | "executive"
  | "legislature"
  | "judiciary"
  | "election"
  | "audit"
  | "press"
  | "custom";

export type NationFeatures = {
  economy: boolean;
  jobs: boolean;
  transfer: boolean;
  shop: boolean;
  tax: boolean;
  investing: boolean;
  writing: boolean;
  boards: boolean;
  legislature: boolean;
  executive: boolean;
  judiciary: boolean;
  election: boolean;
  audit: boolean;
  press: boolean;
  enterprises: boolean;
  realEstate: boolean;
};

export type CitizenPosition = {
  id: string;
  memberId: string;
  institutionName: string;
  branch: InstitutionBranch;
  title: string;
  duties: string;
  appointmentType: "elected" | "appointed" | "volunteer";
  salaryAmount: number;
  termStart: string;
  termEnd?: string;
};

export const NATION_PRESETS: Record<NationPresetKey, { label: string; summary: string; features: NationFeatures }> = {
  economy: {
    label: "경제교실",
    summary: "직업·급여·화폐·상점·저축 중심",
    features: {
      economy: true, jobs: true, transfer: false, shop: true, tax: false, investing: false,
      writing: false, boards: true, legislature: false, executive: false, judiciary: false,
      election: false, audit: false, press: false, enterprises: false, realEstate: false,
    },
  },
  democracy: {
    label: "민주학급",
    summary: "경제교실 + 세금·국고·선거·법률",
    features: {
      economy: true, jobs: true, transfer: false, shop: true, tax: true, investing: false,
      writing: false, boards: true, legislature: true, executive: false, judiciary: false,
      election: true, audit: false, press: false, enterprises: false, realEstate: false,
    },
  },
  nation: {
    label: "학급국가",
    summary: "민주학급 + 입법·행정·사법·예산·감사",
    features: {
      economy: true, jobs: true, transfer: false, shop: true, tax: true, investing: false,
      writing: false, boards: true, legislature: true, executive: true, judiciary: true,
      election: true, audit: true, press: false, enterprises: false, realEstate: false,
    },
  },
  full_simulation: {
    label: "종합 국가 시뮬레이션",
    summary: "학급국가 + 기업·투자·부동산·언론",
    features: {
      economy: true, jobs: true, transfer: true, shop: true, tax: true, investing: true,
      writing: true, boards: true, legislature: true, executive: true, judiciary: true,
      election: true, audit: true, press: true, enterprises: true, realEstate: true,
    },
  },
};
