"use server";

import { revalidatePath } from "next/cache";
import { manageSignup } from "@/lib/auth/signup-management";

export async function updateApproval(form: FormData) {
  try {
    const status = await manageSignup(form);
    if (status === "invalid") return {status,message:"이메일 또는 공급자 ID를 확인해 주세요."};
    if (status === "denied") return {status,message:"가입 승인 권한을 확인할 수 없어요."};
    revalidatePath("/management/members");
    if (status === "added") return {status,message:"7일 동안 한 번 가입할 수 있어요. · #" + String(form.get("id")).slice(0,8)};
    if (status === "cancelled") return {status,message:"사용 전 승인을 취소했어요."};
    return {status,message:"변경된 승인이 없어요. 현재 목록을 확인해 주세요."};
  } catch {
    return {status:"error",message:"처리 결과를 확인할 수 없어요. 목록을 새로 확인해 주세요."};
  }
}
