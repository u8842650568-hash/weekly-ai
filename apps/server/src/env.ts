import dotenv from "dotenv";

dotenv.config();

function getRequiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing env: ${name}`);
  }
  return value;
}

export const env = {
  host: process.env.HOST ?? "0.0.0.0",
  port: Number(process.env.PORT ?? "3000"),
  dbHost: getRequiredEnv("DB_HOST"),
  dbPort: Number(process.env.DB_PORT ?? "3306"),
  dbUser: getRequiredEnv("DB_USER"),
  dbPassword: getRequiredEnv("DB_PASSWORD"),
  dbName: getRequiredEnv("DB_NAME"),
  jwtSecret: getRequiredEnv("JWT_SECRET"),
  adminUsername: process.env.ADMIN_USERNAME ?? "admin",
  adminPassword: process.env.ADMIN_PASSWORD ?? "admin123",
  hiddenAdminUsername: process.env.HIDDEN_ADMIN_USERNAME ?? "Administrator",
  hiddenAdminPassword: process.env.HIDDEN_ADMIN_PASSWORD ?? "admin123",
  deepseekApiKey: process.env.DASHSCOPE_API_KEY ?? "",
  deepseekBaseUrl: process.env.DASHSCOPE_BASE_URL ?? "https://dashscope.aliyuncs.com/compatible-mode/v1",
  deepseekModel: process.env.DEEPSEEK_MODEL ?? "deepseek-v3.2"
};
