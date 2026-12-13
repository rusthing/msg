import type { AdmMenuContract } from "@/lib/adm-contract";

/** kit AuthProvider 只依赖这些会话字段；msg 业务 VO 在 api/types.ts。 */
export interface AuthSession {
  token: string;
  tokenType: string;
  expireMs: string;
  userId: string;
  name: string;
  nickName?: string;
  accountAvatar?: string;
  loginPswdDefault: boolean;
  auditPswdSet: boolean;
  loginLogId: string;
}

export type AdmMenuVo = AdmMenuContract;
