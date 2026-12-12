/// <reference types="vite/client" />

const getApiBaseUrl = () => {
  if (import.meta.env.VITE_API_BASE_URL) {
    return import.meta.env.VITE_API_BASE_URL;
  }
  if (typeof window !== "undefined") {
    const hostname = window.location.hostname;
    if (hostname !== "localhost" && hostname !== "127.0.0.1") {
      return "/api/v1";
    }
  }
  return "http://localhost:4000/api/v1";
};

const API_BASE_URL = getApiBaseUrl();

export class ApiClient {
  private token: string | null = null;

  constructor() {
    this.token = localStorage.getItem("brand_os_token");
  }

  public setToken(token: string | null) {
    this.token = token;
    if (token) {
      localStorage.setItem("brand_os_token", token);
    } else {
      localStorage.removeItem("brand_os_token");
    }
  }

  public getToken(): string | null {
    return this.token;
  }

  private async request<T = any>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(options.headers as Record<string, string>),
    };

    if (this.token) {
      headers["Authorization"] = `Bearer ${this.token}`;
    }

    const response = await fetch(`${API_BASE_URL}${endpoint}`, {
      ...options,
      headers,
    });

    if (!response.ok) {
      let errorMessage = "";
      try {
        const errorData = await response.json();
        errorMessage = errorData.error || errorData.message;
      } catch {
        const textData = await response.text().catch(() => "");
        errorMessage = textData || `HTTP error! Status: ${response.status}`;
      }
      throw new Error(errorMessage || `Request failed with status ${response.status}`);
    }


    return await response.json();
  }

  public draftLinkedInReplies(input: { postUrl: string; postContext: string; comments: string[] }) {
    return this.request<{
      postUrl: string;
      items: Array<{ id: number; comment: string; draft: string | null; skipReason: string | null }>;
    }>("/linkedin/reply-drafts", { method: "POST", body: JSON.stringify(input) });
  }

  public async login(email: string, password: string): Promise<{ token: string; user: any; message?: string }> {
    const data = await this.request("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    if (data.token) {
      this.setToken(data.token);
    }
    return data;
  }

  public async register(name: string, email: string, password: string, role = "USER"): Promise<{ token: string; user: any; message?: string }> {
    const data = await this.request("/auth/register", {
      method: "POST",
      body: JSON.stringify({ name, email, password, role }),
    });
    if (data.token) {
      this.setToken(data.token);
    }
    return data;
  }

  public async forgotPassword(email: string): Promise<{ message: string; resetToken?: string }> {
    return this.request("/auth/forgot-password", {
      method: "POST",
      body: JSON.stringify({ email }),
    });
  }

  public async resetPassword(token: string, newPassword: string): Promise<{ message: string }> {
    return this.request("/auth/reset-password", {
      method: "POST",
      body: JSON.stringify({ token, newPassword }),
    });
  }

  public async getProfile(): Promise<any> {
    return this.request("/auth/me");
  }

  public async getDashboard() {
    return this.request("/dashboard");
  }

  public async refreshDashboard() {
    return this.request("/dashboard/refresh", {
      method: "POST",
    });
  }

  public async getTrends() {
    return this.request("/trends");
  }

  public async getIntelligenceDashboard() {
    return this.request("/intelligence/dashboard");
  }

  public async triggerIntelligenceScan(mode = "ON_DEMAND") {
    return this.request("/intelligence/scan", {
      method: "POST",
      body: JSON.stringify({ mode }),
    });
  }

  public async getLLMProviders() {
    return this.request("/intelligence/providers");
  }

  public async getSourceHealth() {
    return this.request("/intelligence/sources");
  }

  public async triggerTrendScan() {
    return this.request("/trends/scan", { method: "POST" });
  }

  public async generateCustomTrend(prompt: string) {
    return this.request("/trends/generate", {
      method: "POST",
      body: JSON.stringify({ prompt }),
    });
  }

  public async conductResearch(topic: string) {
    return this.request("/research", {
      method: "POST",
      body: JSON.stringify({ topic }),
    });
  }

  public async triggerAgentSwarm(topic?: string) {
    return this.request("/agents/trigger", {
      method: "POST",
      body: JSON.stringify({ topic }),
    });
  }

  public async generateVisualDiagram(topic: string, presetKey?: string) {
    return this.request("/agents/visual-diagram", {
      method: "POST",
      body: JSON.stringify({ topic, presetKey }),
    });
  }


  public async getGatewayLogs() {
    return this.request("/gateway/logs");
  }

  public async getGatewayBenchmarks() {
    return this.request("/gateway/benchmarks");
  }

  public async executeGatewayPrompt(prompt: string, taskType = "general") {
    return this.request("/gateway/execute", {
      method: "POST",
      body: JSON.stringify({ prompt, taskType }),
    });
  }

  public async getPosts() {
    return this.request("/posts");
  }

  public async getArticles() {
    return this.request("/articles");
  }

  public async publishPost(platform: string, content: any) {
    return this.request("/publish", {
      method: "POST",
      body: JSON.stringify({ platform, content }),
    });
  }

  public async getJobs() {
    return this.request("/jobs");
  }

  public async getPublicationLedger() {
    return this.request("/publications/ledger");
  }

  public async getAnalytics() {
    return this.request("/analytics");
  }

  public async getLinkedInProfile() {
    return this.request("/analytics/linkedin-profile");
  }

  public async getTimeSeriesAnalytics() {
    return this.request("/analytics/timeseries");
  }

  public async getRecentPosts() {
    return this.request("/analytics/posts");
  }

  public async getPlugins() {
    return this.request("/plugins");
  }

  public async executePlugin(name: string, action: string, payload: any = {}) {
    return this.request("/plugins/execute", {
      method: "POST",
      body: JSON.stringify({ name, action, payload }),
    });
  }
}

export const api = new ApiClient();
