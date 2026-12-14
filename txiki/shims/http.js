const unsupported = () => {
  throw new Error('node:http is not available in the txiki build');
};

export const createServer = unsupported;
export const request = unsupported;
export const get = unsupported;

export default { createServer, request, get };
