import {
  handleEnglishPageRequest,
  type EnglishPageContext,
} from "../_shared/english-pages.ts";

export function onRequest(context: EnglishPageContext): Promise<Response> {
  return handleEnglishPageRequest(context);
}
