declare module 'ssrf-req-filter' {
  import type { Agent } from 'node:http';

  function ssrfReqFilter(url: string): Agent;
  namespace ssrfReqFilter {
    function requestFilterHandler<T extends Agent>(agent: T): T;
  }

  export = ssrfReqFilter;
}
