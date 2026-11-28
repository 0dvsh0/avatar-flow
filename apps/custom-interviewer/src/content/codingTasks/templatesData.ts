import type { TaskTemplate } from "./templates.js";

export const sumPositive: TaskTemplate = {
  base: "sum-positive",
  entryPoint: "sumPositive",
  sources: {
    typescript: `function sumPositive(nums: number[]): number {
  let total = 0;
  for (let i = 0; i < nums.length; i++) {
    if (nums[i] > 0) {
      total += nums[i];
    }
  }
  return total;
}
`,
    javascript: `function sumPositive(nums) {
  let total = 0;
  for (let i = 0; i < nums.length; i++) {
    if (nums[i] > 0) {
      total += nums[i];
    }
  }
  return total;
}
`,
  },
  testCases: [
    { id: "t1", input: [[1, 2, 3]], expected: 6 },
    { id: "t2", input: [[-1, 2, -3, 4]], expected: 6 },
    { id: "t3", input: [[]], expected: 0 },
    { id: "t4", input: [[5]], expected: 5 },
  ],
  bugs: [
    { suffix: "off-by-one", defectClass: "off-by-one", find: "i < nums.length", replacement: "i < nums.length - 1", exposedTestCaseIds: ["t1", "t2", "t4"] },
    { suffix: "wrong-operator", defectClass: "wrong-operator", find: "nums[i] > 0", replacement: "nums[i] < 0", exposedTestCaseIds: ["t1", "t2", "t4"] },
  ],
};

export const displayName: TaskTemplate = {
  base: "display-name",
  entryPoint: "displayName",
  sources: {
    typescript: `function displayName(user: { name: string; profile: { nickname: string } | null }): string {
  return user.profile?.nickname ?? user.name;
}
`,
    javascript: `function displayName(user) {
  return user.profile?.nickname ?? user.name;
}
`,
  },
  testCases: [
    { id: "t1", input: [{ name: "Ada", profile: { nickname: "ada99" } }], expected: "ada99" },
    { id: "t2", input: [{ name: "Bob", profile: null }], expected: "Bob" },
    { id: "t3", input: [{ name: "Di", profile: null }], expected: "Di" },
  ],
  bugs: [
    { suffix: "null-deref", defectClass: "null-deref", find: "?.", replacement: ".", exposedTestCaseIds: ["t2", "t3"] },
    { suffix: "wrong-operator", defectClass: "wrong-operator", find: "??", replacement: "&&", exposedTestCaseIds: ["t1", "t2", "t3"] },
  ],
};

export const loadTotal: TaskTemplate = {
  base: "load-total",
  entryPoint: "loadTotal",
  sources: {
    typescript: `const PRICES: Record<string, number> = { apple: 3, pear: 5, plum: 7 };

async function fetchPrice(id: string): Promise<number> {
  return PRICES[id] ?? 0;
}

async function loadTotal(ids: string[]): Promise<number> {
  let total = 0;
  for (const id of ids) {
    total += await fetchPrice(id);
  }
  return total;
}
`,
    javascript: `const PRICES = { apple: 3, pear: 5, plum: 7 };

async function fetchPrice(id) {
  return PRICES[id] ?? 0;
}

async function loadTotal(ids) {
  let total = 0;
  for (const id of ids) {
    total += await fetchPrice(id);
  }
  return total;
}
`,
  },
  testCases: [
    { id: "t1", input: [["apple", "pear"]], expected: 8 },
    { id: "t2", input: [["plum"]], expected: 7 },
    { id: "t3", input: [[]], expected: 0 },
  ],
  bugs: [
    { suffix: "missing-await", defectClass: "missing-await", find: "await fetchPrice(id)", replacement: "fetchPrice(id)", exposedTestCaseIds: ["t1", "t2"] },
  ],
};

export const withDefaults: TaskTemplate = {
  base: "with-defaults",
  entryPoint: "withDefaults",
  sources: {
    typescript: `const DEFAULTS: { retries: number; timeout: number } = { retries: 3, timeout: 100 };

function withDefaults(opts: { retries?: number; timeout?: number }): { retries: number; timeout: number } {
  return { ...DEFAULTS, ...opts };
}
`,
    javascript: `const DEFAULTS = { retries: 3, timeout: 100 };

function withDefaults(opts) {
  return { ...DEFAULTS, ...opts };
}
`,
  },
  testCases: [
    { id: "t1", input: [{ retries: 5 }], expected: { retries: 5, timeout: 100 } },
    { id: "t2", input: [{}], expected: { retries: 3, timeout: 100 } },
    { id: "t3", input: [{ timeout: 50 }], expected: { retries: 3, timeout: 50 } },
  ],
  bugs: [
    { suffix: "mutated-shared-state", defectClass: "mutated-shared-state", find: "{ ...DEFAULTS, ...opts }", replacement: "Object.assign(DEFAULTS, opts)", exposedTestCaseIds: ["t2", "t3"] },
  ],
};
