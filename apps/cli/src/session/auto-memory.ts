import { createHash } from 'node:crypto';

const MAX_CONVENTION_LENGTH = 200;
const WORKSPACE_CONVENTION =
  /^(?:本|这个|当前)仓库(?:以后|今后|长期)(?:统一|默认|始终|都)(?:使用|用|采用|遵循)[^\r\n。！？?!；;]+[。.]?$/u;
const TEMPORARY_OR_SENSITIVE =
  /这次|本次|暂时|例外|密码|密钥|令牌|token|secret|password/iu;

/** 实验只从当轮用户输入识别明确、单行的仓库约定。 */
export function extractWorkspaceMemory(
  input: string,
): { id: string; text: string } | undefined {
  const text = input.trim();
  if (
    text.length > MAX_CONVENTION_LENGTH ||
    !WORKSPACE_CONVENTION.test(text) ||
    TEMPORARY_OR_SENSITIVE.test(text)
  ) {
    return undefined;
  }
  const digest = createHash('sha256').update(text).digest('hex').slice(0, 24);
  return { id: `auto-${digest}`, text };
}
