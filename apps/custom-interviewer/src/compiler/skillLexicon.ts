// Versioned Skill_Lexicon: technical skill terms and aliases grouped by category,
// plus generic fill Competencies per Seniority_Level (Req 4.3, 4.5).
// Static data only. No text here is derived from any Job_Description.

export const SKILL_LEXICON_VERSION = "1.0.0";

export const SKILL_CATEGORIES = [
  "frontend",
  "backend",
  "data",
  "mobile",
  "infrastructure",
  "testing",
  "security",
  "generalist",
] as const;
export type SkillCategory = (typeof SKILL_CATEGORIES)[number];

export const SENIORITY_LEVELS = ["junior", "mid", "senior", "staff"] as const;
export type Seniority = (typeof SENIORITY_LEVELS)[number];

export interface SkillEntry {
  /** 1..64 chars from [a-z0-9-]. */
  id: string;
  label: string;
  category: SkillCategory;
  /** Lowercase alternative spellings matched alongside the label. */
  aliases: readonly string[];
}

export interface GenericSkillEntry extends SkillEntry {
  /** Always "generalist": generic fill entries are keyed to the generalist question set. */
  category: "generalist";
}

const s = (id: string, label: string, category: SkillCategory, aliases: readonly string[]): SkillEntry => ({
  id,
  label,
  category,
  aliases,
});

export const SKILL_LEXICON: readonly SkillEntry[] = [
  // frontend
  s("react", "React", "frontend", ["react", "react.js", "reactjs"]),
  s("typescript", "TypeScript", "frontend", ["typescript", "ts"]),
  s("javascript", "JavaScript", "frontend", ["javascript", "js", "ecmascript", "es6"]),
  s("css", "CSS", "frontend", ["css", "css3", "sass", "scss", "tailwind"]),
  s("html", "HTML", "frontend", ["html", "html5", "semantic markup"]),
  s("vue", "Vue", "frontend", ["vue", "vue.js", "vuejs"]),
  s("angular", "Angular", "frontend", ["angular", "angularjs"]),
  s("web-performance", "Web Performance", "frontend", ["web performance", "core web vitals", "lighthouse"]),
  s("accessibility", "Accessibility", "frontend", ["accessibility", "a11y", "wcag", "aria"]),

  // backend
  s("nodejs", "Node.js", "backend", ["node.js", "nodejs", "node"]),
  s("python", "Python", "backend", ["python", "django", "flask", "fastapi"]),
  s("java", "Java", "backend", ["java", "spring", "spring boot"]),
  s("go", "Go", "backend", ["golang", "go lang"]),
  s("rest-api", "REST APIs", "backend", ["rest", "restful", "rest api", "http api"]),
  s("graphql", "GraphQL", "backend", ["graphql", "apollo"]),
  s("microservices", "Microservices", "backend", ["microservices", "microservice", "service-oriented"]),
  s("message-queues", "Message Queues", "backend", ["kafka", "rabbitmq", "sqs", "message queue", "pub/sub"]),
  s("caching", "Caching", "backend", ["caching", "redis", "memcached", "cdn caching"]),

  // data
  s("sql", "SQL", "data", ["sql", "postgres", "postgresql", "mysql", "sqlite"]),
  s("nosql", "NoSQL", "data", ["nosql", "mongodb", "dynamodb", "cassandra"]),
  s("data-modeling", "Data Modeling", "data", ["data modeling", "data modelling", "schema design"]),
  s("etl", "ETL Pipelines", "data", ["etl", "elt", "data pipeline", "airflow", "dbt"]),
  s("spark", "Spark", "data", ["spark", "pyspark", "databricks"]),
  s("data-warehouse", "Data Warehousing", "data", ["data warehouse", "snowflake", "bigquery", "redshift"]),
  s("machine-learning", "Machine Learning", "data", ["machine learning", "ml", "scikit-learn", "pytorch", "tensorflow"]),
  s("analytics", "Analytics", "data", ["analytics", "data analysis", "business intelligence", "bi"]),

  // mobile
  s("ios", "iOS", "mobile", ["ios", "swift", "swiftui", "objective-c"]),
  s("android", "Android", "mobile", ["android", "kotlin", "jetpack compose"]),
  s("react-native", "React Native", "mobile", ["react native", "react-native"]),
  s("flutter", "Flutter", "mobile", ["flutter", "dart"]),
  s("mobile-performance", "Mobile Performance", "mobile", ["mobile performance", "app startup", "battery usage"]),
  s("offline-sync", "Offline Sync", "mobile", ["offline sync", "offline-first", "local storage sync"]),
  s("push-notifications", "Push Notifications", "mobile", ["push notifications", "apns", "fcm"]),
  s("app-release", "App Release", "mobile", ["app store", "play store", "app release", "testflight"]),

  // infrastructure
  s("aws", "AWS", "infrastructure", ["aws", "amazon web services", "ec2", "s3", "lambda"]),
  s("gcp", "GCP", "infrastructure", ["gcp", "google cloud"]),
  s("azure", "Azure", "infrastructure", ["azure"]),
  s("kubernetes", "Kubernetes", "infrastructure", ["kubernetes", "k8s", "helm"]),
  s("docker", "Docker", "infrastructure", ["docker", "containers", "containerization"]),
  s("terraform", "Terraform", "infrastructure", ["terraform", "infrastructure as code", "iac", "pulumi"]),
  s("ci-cd", "CI/CD", "infrastructure", ["ci/cd", "cicd", "continuous integration", "github actions", "jenkins"]),
  s("observability", "Observability", "infrastructure", ["observability", "monitoring", "prometheus", "grafana", "tracing"]),
  s("linux", "Linux", "infrastructure", ["linux", "bash", "shell scripting"]),

  // testing
  s("unit-testing", "Unit Testing", "testing", ["unit testing", "unit tests", "jest", "vitest", "junit", "pytest"]),
  s("integration-testing", "Integration Testing", "testing", ["integration testing", "integration tests", "contract testing"]),
  s("e2e-testing", "End-to-End Testing", "testing", ["end-to-end", "e2e", "cypress", "playwright", "selenium"]),
  s("test-automation", "Test Automation", "testing", ["test automation", "automated testing", "qa automation"]),
  s("tdd", "Test-Driven Development", "testing", ["tdd", "test-driven", "bdd"]),
  s("load-testing", "Load Testing", "testing", ["load testing", "performance testing", "k6", "jmeter", "locust"]),
  s("test-strategy", "Test Strategy", "testing", ["test strategy", "test plan", "quality assurance", "qa"]),

  // security
  s("appsec", "Application Security", "security", ["application security", "appsec", "owasp", "secure coding"]),
  s("authn-authz", "Authentication and Authorization", "security", ["authentication", "authorization", "oauth", "oidc", "sso", "jwt"]),
  s("cryptography", "Cryptography", "security", ["cryptography", "encryption", "tls", "ssl", "hashing"]),
  s("threat-modeling", "Threat Modeling", "security", ["threat modeling", "threat modelling", "risk assessment"]),
  s("vuln-management", "Vulnerability Management", "security", ["vulnerability management", "penetration testing", "pentest", "sast", "dast"]),
  s("secrets-management", "Secrets Management", "security", ["secrets management", "vault", "key management", "kms"]),
  s("incident-response", "Incident Response", "security", ["incident response", "security incident", "forensics"]),
];

/**
 * Generic fill Competencies per Seniority_Level, in the order the compiler appends them
 * (Req 4.5). Each list has at least 4 entries so a Competency list can always reach 4.
 */
export const GENERIC_SKILLS: Readonly<Record<Seniority, readonly GenericSkillEntry[]>> = {
  junior: [
    { id: "generic-problem-solving", label: "Problem Solving", category: "generalist", aliases: [] },
    { id: "generic-code-fundamentals", label: "Coding Fundamentals", category: "generalist", aliases: [] },
    { id: "generic-debugging", label: "Debugging", category: "generalist", aliases: [] },
    { id: "generic-learning-agility", label: "Learning Agility", category: "generalist", aliases: [] },
  ],
  mid: [
    { id: "generic-problem-solving", label: "Problem Solving", category: "generalist", aliases: [] },
    { id: "generic-code-quality", label: "Code Quality", category: "generalist", aliases: [] },
    { id: "generic-debugging", label: "Debugging", category: "generalist", aliases: [] },
    { id: "generic-collaboration", label: "Collaboration", category: "generalist", aliases: [] },
  ],
  senior: [
    { id: "generic-system-design", label: "System Design", category: "generalist", aliases: [] },
    { id: "generic-code-quality", label: "Code Quality", category: "generalist", aliases: [] },
    { id: "generic-technical-tradeoffs", label: "Technical Trade-offs", category: "generalist", aliases: [] },
    { id: "generic-mentoring", label: "Mentoring", category: "generalist", aliases: [] },
  ],
  staff: [
    { id: "generic-system-design", label: "System Design", category: "generalist", aliases: [] },
    { id: "generic-technical-strategy", label: "Technical Strategy", category: "generalist", aliases: [] },
    { id: "generic-technical-tradeoffs", label: "Technical Trade-offs", category: "generalist", aliases: [] },
    { id: "generic-cross-team-influence", label: "Cross-Team Influence", category: "generalist", aliases: [] },
  ],
};
