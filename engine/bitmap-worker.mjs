// Match Three's texture upload orientation without main-thread canvas
// readbacks. The input buffer can still belong to the IndexedDB writer.
self.onmessage = async ({data:{id,buffer,flip}}) => {
  let image;
  try {
    image = await createImageBitmap(new Blob([buffer]), {
      premultiplyAlpha:'none', colorSpaceConversion:'none',
    });
    const {width,height} = image;
    const ctx = new OffscreenCanvas(width,height).getContext('2d',{willReadFrequently:true});
    if (flip) ctx.setTransform(1,0,0,-1,0,height);
    ctx.drawImage(image,0,0);
    const pixels = ctx.getImageData(0,0,width,height).data.buffer;
    self.postMessage({id,width,height,pixels}, [pixels]);
  } catch {
    self.postMessage({id});
  } finally {
    image?.close();
  }
};
