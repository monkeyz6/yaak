import type { HttpResponse } from "@yaakapp-internal/models";
import { analyzeAiResponse, type AiResponseAnalysis } from "@yaakapp-internal/sse";
import { useDeferredValue, useMemo } from "react";
import { useHttpRequestBody } from "./useHttpRequestBody";

export function useAiResponseAnalysis({
  response,
  responseText,
  eventStream,
}: {
  response: HttpResponse;
  responseText: string | null | undefined;
  eventStream: boolean;
}): AiResponseAnalysis | null {
  // Parsing large streams is synchronous; defer it so streaming updates never block input
  const deferredText = useDeferredValue(responseText);
  const preliminary = useMemo(
    () => analyzeResponseText(deferredText, null, eventStream),
    [eventStream, deferredText],
  );
  const requestBody = useHttpRequestBody(preliminary == null ? null : response);

  return useMemo(() => {
    if (preliminary == null) return null;
    return (
      analyzeResponseText(deferredText, requestBody.data?.bodyText ?? null, eventStream) ??
      preliminary
    );
  }, [eventStream, preliminary, requestBody.data?.bodyText, deferredText]);
}

function analyzeResponseText(
  responseText: string | null | undefined,
  requestText: string | null,
  eventStream: boolean,
): AiResponseAnalysis | null {
  if (responseText == null || responseText.length === 0) return null;
  try {
    return analyzeAiResponse({ responseText, requestText, eventStream });
  } catch (error) {
    console.warn("Failed to analyze AI response", error);
    return null;
  }
}
