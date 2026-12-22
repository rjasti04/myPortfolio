export interface SkillList {
  icon: string;
  label: string;
  skills: string[];
}

/** One card per entry; a card holds one or two lists. */
export const SKILL_CARDS: SkillList[][] = [
  [
    {
      icon: "cloud",
      label: "Cloud & Serverless",
      skills: [
        "Amazon Redshift",
        "Amazon Bedrock",
        "Amazon S3",
        "AWS Glue",
        "AWS Lambda",
        "Amazon Athena",
        "DynamoDB",
        "API Gateway",
        "CloudWatch",
        "Amazon EKS",
        "Amazon ECS",
        "EC2",
        "RDS",
        "IAM",
        "SNS",
        "SQS",
        "Glacier",
      ],
    },
  ],
  [
    {
      icon: "server",
      label: "Backend",
      skills: [
        "FastAPI",
        "AsyncIO & asyncpg",
        "boto3",
        "SQLAlchemy",
        "Pydantic",
        "Uvicorn (ASGI)",
        "Nginx",
        "Apache (httpd)",
        "JWT & OAuth2",
        "REST & SSE Streaming",
        "Structured Logging",
        "Multiprocessing",
        "Multithreading",
      ],
    },
  ],
  [
    {
      icon: "network-wired",
      label: "Data Engineering & BI",
      skills: ["ETL/ELT Design & Pipelines", "CDC", "Matillion", "PySpark", "Looker", "Pandas", "NumPy"],
    },
    {
      icon: "code",
      label: "Languages & Scripting",
      skills: ["Python", "T-SQL", "PL/pgSQL", "SQL", "Bash / Linux"],
    },
  ],
  [
    {
      icon: "database",
      label: "Databases & Middleware",
      skills: [
        "PostgreSQL",
        "SQL Server",
        "Amazon Redshift",
        "MySQL",
        "Supabase",
        "Dell Boomi",
        "Redis",
        "Apache Kafka",
        "RabbitMQ",
        "Elasticsearch",
        "DynamoDB",
        "Alembic",
      ],
    },
  ],
  [
    {
      icon: "robot",
      label: "AI & Agentic Engineering",
      skills: [
        "Amazon Bedrock",
        "Claude Code & CLI",
        "Multi-Agent Orchestration",
        "Task Complexity Orchestration",
        "Autonomous Verification Loops",
        "Intent & Spec Driven Planning",
        "Agent Skills",
        "Plugins & MCP/Skill Extensions",
        "Lifecycle & Tool Hooks",
        "Context Budgeting",
        "A11y & Security Guardrails",
        "Data Agent Kit",
      ],
    },
  ],
  [
    {
      icon: "screwdriver-wrench",
      label: "DevOps, Testing & Tooling",
      skills: [
        "Git",
        "Docker",
        "Terraform",
        "Kubernetes",
        "Helm",
        "GitHub Actions CI/CD",
        "Pytest",
        "Ruff / ESLint",
        "Security Scanning",
      ],
    },
  ],
];
