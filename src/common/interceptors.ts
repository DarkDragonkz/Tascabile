import { PaperbackInterceptor, type Request, type Response } from "@paperback/types";

/** Adds what every site expects: its own `Referer` and the device's User-Agent. */
export class SiteInterceptor extends PaperbackInterceptor {
  constructor(
    id: string,
    protected readonly baseUrl: string,
  ) {
    super(id);
  }

  override async interceptRequest(request: Request): Promise<Request> {
    request.headers = {
      ...request.headers,
      referer: `${this.baseUrl}/`,
      "user-agent": await Application.getDefaultUserAgent(),
    };
    return request;
  }

  override async interceptResponse(
    _request: Request,
    _response: Response,
    data: ArrayBuffer,
  ): Promise<ArrayBuffer> {
    return data;
  }
}
