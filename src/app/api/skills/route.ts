import { handle } from "@/lib/server/http";
import { listSkills } from "@/lib/server/skills";

export async function GET() {
  return handle(async () => ({ skills: listSkills() }));
}
