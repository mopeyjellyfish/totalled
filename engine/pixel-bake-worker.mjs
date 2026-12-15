self.onmessage = async ({data:{moduleUrl,name,size}}) => {
  try {
    const generators = await import(moduleUrl);
    const {buffer} = generators[name](size);
    self.postMessage(buffer,[buffer]);
  } catch {
    self.postMessage(null);
  }
};
