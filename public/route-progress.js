// Project the aircraft onto great-circle route legs, including the date line.
export function routeProgress(points, position, previous=null) {
  if(!points.length || !Number.isFinite(position?.latitude) || !Number.isFinite(position?.longitude))return null;
  if(points.length===1)return 0;
  const rad=x=>x*Math.PI/180;
  const vector=(lat,lon)=>[Math.cos(rad(lat))*Math.cos(rad(lon)),Math.cos(rad(lat))*Math.sin(rad(lon)),Math.sin(rad(lat))];
  const dot=(a,b)=>a.reduce((sum,x,i)=>sum+x*b[i],0);
  const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const angle=(a,b)=>Math.atan2(Math.hypot(...cross(a,b)),dot(a,b));
  const aircraft=vector(position.latitude,position.longitude);
  let best=null;
  for(let i=0;i<points.length-1;i++) {
    const a=vector(points[i].lat,points[i].lon),b=vector(points[i+1].lat,points[i+1].lon);
    const arc=angle(a,b),normal=cross(a,b),length=Math.hypot(...normal);
    if(length<1e-10)continue;
    const n=normal.map(x=>x/length),tangent=cross(n,a);
    const along=Math.atan2(dot(aircraft,tangent),dot(aircraft,a));
    const fraction=Math.max(0,Math.min(1,along/arc));
    const at=a.map((x,k)=>x*Math.cos(arc*fraction)+tangent[k]*Math.sin(arc*fraction));
    const distance=angle(aircraft,at);
    const progress=i+fraction;
    if(!best || distance<best.distance-1e-6 || Math.abs(distance-best.distance)<=1e-6 && previous!=null && Math.abs(progress-previous)<Math.abs(best.progress-previous))best={distance,progress};
  }
  return best?.progress ?? 0;
}
