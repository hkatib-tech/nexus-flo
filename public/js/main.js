// Navbar scroll effect
const navbar = document.getElementById('navbar');
window.addEventListener('scroll', () => {
  navbar.classList.toggle('scrolled', window.scrollY > 20);
});

// Mobile menu toggle
const hamburger = document.getElementById('hamburger');
const mobileMenu = document.getElementById('mobileMenu');
hamburger.addEventListener('click', () => {
  mobileMenu.classList.toggle('open');
});

// Close mobile menu on link click
mobileMenu.querySelectorAll('a').forEach(link => {
  link.addEventListener('click', () => mobileMenu.classList.remove('open'));
});

// Animate elements on scroll
const observer = new IntersectionObserver((entries) => {
  entries.forEach(entry => {
    if (entry.isIntersecting) {
      entry.target.style.opacity = '1';
      entry.target.style.transform = 'translateY(0)';
    }
  });
}, { threshold: 0.1 });

document.querySelectorAll('.feature-card, .step, .testimonial, .pricing-card, .stat').forEach(el => {
  el.style.opacity = '0';
  el.style.transform = 'translateY(20px)';
  el.style.transition = 'opacity 0.5s ease, transform 0.5s ease';
  observer.observe(el);
});

// Animate ticker prices (subtle live feel)
function jitter(el, base, isUp) {
  const delta = (Math.random() * 0.4 - 0.2).toFixed(2);
  const newVal = (parseFloat(base) + parseFloat(delta)).toFixed(2);
  el.textContent = '$' + newVal;
}

const prices = document.querySelectorAll('.price');
const baseValues = Array.from(prices).map(p => p.textContent.replace('$', ''));

setInterval(() => {
  prices.forEach((el, i) => {
    const delta = (Math.random() * 0.6 - 0.3).toFixed(2);
    const newVal = (parseFloat(baseValues[i]) + parseFloat(delta)).toFixed(2);
    el.textContent = '$' + newVal;
  });
}, 2500);
