// Simplified world and equatorial Maritime Continent coastlines as [lon, lat] rings.
export const WORLD_POLYGONS = [
  // North America
  [[-168,65],[-162,70],[-140,70],[-126,70],[-110,69],[-94,69],[-80,62],[-78,52],[-64,60],[-55,52],[-66,44],[-75,35],[-80,25],[-83,30],[-97,26],[-96,19],[-87,21],[-84,10],[-78,8],[-82,9],[-88,13],[-95,16],[-105,20],[-110,24],[-117,32],[-125,42],[-125,49],[-138,59],[-152,60],[-164,55],[-166,60]],
  // Greenland
  [[-52,60],[-42,60],[-20,70],[-18,81],[-45,83],[-70,77],[-58,70]],
  // Cuba / Hispaniola
  [[-85,22],[-74,20],[-76,22],[-83,23]],
  [[-74,18],[-68,18],[-69,20],[-73,20]],
  // South America
  [[-78,9],[-70,11],[-60,8],[-50,1],[-35,-6],[-38,-15],[-42,-23],[-52,-33],[-63,-42],[-67,-54],[-74,-50],[-72,-35],[-71,-18],[-81,-5],[-78,2]],
  // Europe
  [[-9,37],[-9,43],[-2,43],[-4,48],[2,51],[8,54],[10,58],[5,61],[15,69],[28,71],[32,69],[42,67],[60,68],[60,55],[46,47],[38,45],[28,41],[24,37],[16,38],[12,44],[4,43],[-5,36]],
  // UK & Ireland
  [[-5,50],[1,51],[0,58],[-6,58],[-5,52]],
  [[-10,52],[-6,52],[-6,55],[-10,54]],
  // Iceland
  [[-24,64],[-14,64],[-14,66],[-23,66]],
  // Africa
  [[-17,15],[-13,27],[-6,35],[10,37],[20,32],[32,31],[43,12],[51,12],[42,0],[40,-15],[35,-25],[26,-34],[18,-34],[12,-18],[10,4],[2,6],[-8,5],[-15,10]],
  // Madagascar
  [[44,-25],[47,-25],[50,-15],[49,-12],[45,-17]],
  // Eurasia (Asia mainland)
  [[26,40],[35,36],[36,30],[48,30],[58,22],[52,13],[43,13],[34,31],[30,41],[40,47],[50,40],[55,26],[66,25],[72,21],[77,8],[80,15],[88,22],[95,16],[98,10],[103,1.3],[101,3.5],[99,8],[101,13],[105,10],[109,12],[106,20],[110,20],[120,24],[122,31],[120,38],[126,35],[129,39],[135,43],[141,53],[155,60],[162,55],[172,64],[178,66],[160,70],[135,73],[105,76],[72,72],[60,68],[60,55],[46,47],[38,45]],
  // Sri Lanka
  [[79.7,6.0],[81.8,6.3],[81.2,8.6],[80.0,9.5]],
  // Japan
  [[130,31],[133,33],[137,35],[141,38],[145,44],[141,45],[139,40],[135,36],[131,34]],
  // Taiwan
  [[120.2,22.0],[121.6,22.8],[121.9,25.2],[120.5,24.4]],
  // Philippines (Luzon, Visayas, Mindanao)
  [[120.1,14.5],[122.0,13.0],[124.1,12.9],[122.5,16.5],[122.2,18.5],[120.4,18.2],[119.9,15.5]],
  [[122.0,10.0],[124.0,9.5],[125.6,10.8],[124.5,12.3],[122.4,11.6]],
  [[122.2,7.0],[124.3,6.0],[126.2,6.5],[126.3,8.5],[125.0,9.6],[123.3,8.5]],
  // Sumatra
  [[95.3,5.5],[98.8,3.6],[101.6,1.2],[104.0,-1.0],[105.9,-5.8],[104.0,-5.4],[100.8,-1.8],[97.2,2.1]],
  // Java & Bali
  [[105.4,-6.1],[108.5,-6.4],[111.5,-6.8],[114.4,-8.2],[113.0,-8.6],[108.5,-7.7],[105.6,-6.9]],
  [[114.5,-8.1],[115.6,-8.2],[115.5,-8.8],[114.5,-8.6]],
  // Borneo
  [[109.0,1.2],[111.8,2.9],[115.2,5.0],[117.0,7.0],[118.8,5.1],[118.2,1.5],[116.5,-1.5],[115.5,-3.6],[111.8,-3.3],[109.8,-1.5]],
  // Sulawesi
  [[118.9,-5.2],[120.5,-5.5],[122.3,-4.2],[121.2,-2.2],[124.9,1.4],[122.9,1.0],[120.2,0.5],[119.5,-2.5]],
  // Halmahera / Maluku
  [[127.4,-0.5],[128.6,0.2],[128.0,2.1],[127.3,0.9]],
  [[126.0,-3.5],[127.3,-3.8],[129.0,-3.0],[127.9,-2.8]],
  // Timor
  [[123.5,-10.3],[127.2,-8.4],[126.8,-8.8],[123.8,-9.6]],
  // New Guinea
  [[131.0,-1.4],[134.5,-0.5],[138.8,-2.1],[142.5,-3.0],[147.8,-6.2],[150.2,-10.2],[146.5,-9.5],[141.0,-8.8],[136.0,-5.5],[132.5,-4.0]],
  // Australia
  [[114,-22],[122,-17],[131,-12],[136,-12],[142,-11],[146,-17],[153,-27],[150,-37],[141,-38],[130,-32],[115,-34]],
  // Tasmania
  [[144.8,-41.0],[148.2,-41.0],[147.5,-43.3],[145.5,-43.0]],
  // New Zealand
  [[172.7,-34.5],[178.0,-37.5],[175.0,-41.5],[173.8,-39.0]],
  [[172.0,-41.0],[174.0,-41.6],[169.0,-46.5],[166.8,-45.5]],
  // Antarctica
  [[-180,-72],[-120,-74],[-65,-65],[-58,-72],[0,-70],[60,-68],[120,-67],[170,-72],[180,-72],[180,-85],[-180,-85]],
];

export function createEarthTextureCanvas(width = 2048, height = 1024) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  const toX = (lon) => ((lon + 180) / 360) * width;
  const toY = (lat) => ((90 - lat) / 180) * height;

  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = "#141418";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let lon = -180; lon <= 180; lon += 15) {
    const x = Math.round(toX(lon)) + 0.5;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    const y = Math.round(toY(lat)) + 0.5;
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();

  ctx.fillStyle = "#0A0A0E";
  ctx.strokeStyle = "#1F1F26";
  ctx.lineWidth = 1.4;
  for (const ring of WORLD_POLYGONS) {
    ctx.beginPath();
    ring.forEach(([lon, lat], idx) => {
      const x = toX(lon);
      const y = toY(lat);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  ctx.save();
  ctx.strokeStyle = "#1F1F26";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  const eqY = Math.round(toY(0)) + 0.5;
  ctx.moveTo(0, eqY);
  ctx.lineTo(width, eqY);
  ctx.stroke();

  ctx.strokeStyle = "rgba(6, 182, 212, 0.32)";
  ctx.lineWidth = 1.1;
  ctx.setLineDash([8, 6]);
  ctx.beginPath();
  for (const lat of [-10, 10]) {
    const y = Math.round(toY(lat)) + 0.5;
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();
  ctx.restore();

  return canvas;
}

export function createCloudTextureCanvas(cloudGrid, offsetDeg = 0) {
  if (!cloudGrid || !Array.isArray(cloudGrid.values) || !cloudGrid.values.length) {
    return null;
  }
  const rows = cloudGrid.rows || cloudGrid.values.length;
  const cols = cloudGrid.cols || cloudGrid.values[0].length;

  const rawCanvas = document.createElement("canvas");
  rawCanvas.width = cols;
  rawCanvas.height = rows;
  const rctx = rawCanvas.getContext("2d");
  const img = rctx.createImageData(cols, rows);
  const data = img.data;

  const lonShiftCols = ((offsetDeg / 360) * cols) % cols;
  for (let r = 0; r < rows; r += 1) {
    // Flip latitude row so north (lat_max) is at canvas y=0.
    const srcRow = cloudGrid.values[rows - 1 - r];
    const latEdgeFade = Math.min(1, Math.min(r, rows - 1 - r) / 2.2);
    for (let c = 0; c < cols; c += 1) {
      let srcC = Math.round(c - lonShiftCols) % cols;
      if (srcC < 0) srcC += cols;
      const v = Number(srcRow[srcC]) || 0;
      const alpha = Math.max(0, Math.min(1, (v - 0.25) / 0.75)) * 0.56 * latEdgeFade;
      const idx = (r * cols + c) * 4;
      data[idx] = 203;
      data[idx + 1] = 213;
      data[idx + 2] = 225;
      data[idx + 3] = Math.round(alpha * 255);
    }
  }
  rctx.putImageData(img, 0, 0);

  const out = document.createElement("canvas");
  out.width = 1024;
  out.height = 192;
  const octx = out.getContext("2d");
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = "high";
  octx.drawImage(rawCanvas, 0, 0, out.width, out.height);
  return out;
}
