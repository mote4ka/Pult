from django import forms
from django.contrib.auth import login
from django.contrib.auth.decorators import login_required
from django.contrib.auth.forms import UserCreationForm
from django.contrib.auth.views import LoginView, LogoutView
from django.views.generic import TemplateView
from django.db import IntegrityError, transaction
from django.db.models import F
from django.http import HttpResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import path
from django.utils import timezone
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_POST

from .models import Subscription


class CardForm(forms.ModelForm):
    class Meta:
        model = Subscription
        fields = ["alias", "provider", "plan", "renewal"]
        widgets = {
            "renewal": forms.DateInput(format="%Y-%m-%d", attrs={"type": "date"}),
            "alias": forms.TextInput(attrs={"placeholder": "Работа"}),
            "provider": forms.TextInput(attrs={"list": "services", "placeholder": "ChatGPT"}),
            "plan": forms.TextInput(attrs={"placeholder": "Plus"}),
        }


def signup(request):
    form = UserCreationForm(request.POST if request.method == "POST" else None)
    if request.method == "POST" and form.is_valid():
        user = form.save()
        login(request, user)
        return redirect("/")
    return render(request, "page.html", {"form": form, "signup": True})


def stale():
    return HttpResponse("Карточка изменилась. Откройте список заново и проверьте данные.", status=409)


@never_cache
@login_required
def dashboard(request, pk=None):
    cards = Subscription.objects.filter(owner=request.user)
    card = get_object_or_404(cards, pk=pk) if pk else None
    form = CardForm(request.POST if request.method == "POST" else None, instance=card)
    if request.method == "POST" and form.is_valid():
        try:
            with transaction.atomic():
                if card:
                    if request.POST.get("revision") != str(card.revision):
                        return stale()
                    changed = cards.filter(pk=pk, revision=card.revision).update(
                        **form.cleaned_data, revision=F("revision") + 1, updated=timezone.now())
                    if not changed:
                        return stale()
                else:
                    Subscription.objects.create(owner=request.user, **form.cleaned_data)
        except IntegrityError:
            form.add_error("alias", "У этого сервиса уже есть такой профиль.")
        else:
            return redirect("/")
    return render(request, "page.html", {"cards": cards, "form": form, "card": card, "panel": True})


@login_required
@require_POST
def remove(request, pk):
    cards = Subscription.objects.filter(owner=request.user, pk=pk)
    card = get_object_or_404(cards)
    if request.POST.get("revision") != str(card.revision):
        return stale()
    if not cards.filter(revision=card.revision).delete()[0]:
        return stale()
    return redirect("/")


urlpatterns = [
    path("draft/", login_required(TemplateView.as_view(template_name="draft.html"))),
    path("", dashboard),
    path("signup/", signup),
    path("login/", LoginView.as_view(template_name="page.html")),
    path("logout/", LogoutView.as_view()),
    path("edit/<uuid:pk>/", dashboard),
    path("remove/<uuid:pk>/", remove),
]
