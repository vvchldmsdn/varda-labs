const colors = ["#677fa5","#9baacc","#b4a8c7","#c8b6ae","#8c9bb8","#91a8ba","#7b8ba3","#aebed0","#d1bcb4","#9ca7b9"];
export const mobileAllocationColor = (index: number) => colors[index % colors.length];
