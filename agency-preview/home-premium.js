(() => {
  const photo = document.getElementById("hero-photo");
  if (!photo) return;
  const motionOff = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const finePointer = window.matchMedia("(pointer: fine)").matches;
  let pointerFrame = 0;
  let scrollFrame = 0;

  if (!motionOff && finePointer) {
    photo.addEventListener("pointermove", event => {
      if (event.pointerType !== "mouse") return;
      const rect = photo.getBoundingClientRect();
      const px = (event.clientX - rect.left) / rect.width - 0.5;
      const py = (event.clientY - rect.top) / rect.height - 0.5;
      cancelAnimationFrame(pointerFrame);
      pointerFrame = requestAnimationFrame(() => {
        photo.style.setProperty("--tilt-x", (px * 3.2).toFixed(2) + "deg");
        photo.style.setProperty("--tilt-y", (py * -2.4).toFixed(2) + "deg");
        photo.style.setProperty("--scene-x", (px * -10).toFixed(1) + "px");
        photo.style.setProperty("--scene-y", (py * -8).toFixed(1) + "px");
      });
    }, { passive: true });
    photo.addEventListener("pointerleave", () => {
      photo.style.setProperty("--tilt-x", "0deg");
      photo.style.setProperty("--tilt-y", "0deg");
      photo.style.setProperty("--scene-x", "0px");
      photo.style.setProperty("--scene-y", "0px");
    }, { passive: true });
  }

  const updateParallax = () => {
    const rect = photo.getBoundingClientRect();
    const visible = rect.bottom > 0 && rect.top < window.innerHeight;
    if (visible && !motionOff) {
      const shift = Math.max(-9, Math.min(9, (rect.top - window.innerHeight * 0.18) * -0.018));
      photo.style.setProperty("--parallax-y", shift.toFixed(2) + "px");
    }
    scrollFrame = 0;
  };
  window.addEventListener("scroll", () => {
    if (!scrollFrame) scrollFrame = requestAnimationFrame(updateParallax);
  }, { passive: true });
  window.addEventListener("resize", updateParallax, { passive: true });
  updateParallax();
})();
(() => {
  const reports=document.getElementById("calc-reports");
  const hours=document.getElementById("calc-hours");
  const rate=document.getElementById("calc-rate");
  const cost=document.getElementById("calc-cost");
  const breakEven=document.getElementById("calc-breakeven");
  if(!reports||!hours||!rate||!cost||!breakEven)return;
  const money=new Intl.NumberFormat("en-IN",{style:"currency",currency:"INR",maximumFractionDigits:0});
  const clamp=(value,min,max)=>Math.min(max,Math.max(min,Number.isFinite(value)?value:min));
  const update=()=>{
    const count=clamp(Number(reports.value),0,10000);
    const time=clamp(Number(hours.value),0,1000);
    const hourly=clamp(Number(rate.value),0,10000000);
    const total=count*time*hourly;
    cost.textContent=money.format(total);
    breakEven.textContent=hourly>0?(4999/hourly).toFixed(1)+" hours / month":"Enter an hourly cost";
  };
  [reports,hours,rate].forEach(input=>input.addEventListener("input",update,{passive:true}));
  update();
})();
