import { Controller, Get } from "@nestjs/common";

@Controller("health")
export class HealthController {
  /** For Dokploy's health check. Says nothing about the key. */
  @Get()
  check() {
    return { status: "ok" };
  }
}
