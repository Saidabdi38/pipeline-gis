from django.contrib.auth.decorators import login_required
from django.shortcuts import render
from pipelines.models import Pipeline, PipelinePoint, PipelineIssue, MaintenanceTask

@login_required
def summary(request):
    context = {
        'pipeline_count': Pipeline.objects.count(),
        'point_count': PipelinePoint.objects.count(),
        'issue_count': PipelineIssue.objects.count(),
        'open_issue_count': PipelineIssue.objects.exclude(status='resolved').count(),
        'task_count': MaintenanceTask.objects.count(),
        'open_task_count': MaintenanceTask.objects.exclude(status='done').count(),
        'pipelines': Pipeline.objects.prefetch_related('points').order_by('name'),
    }
    return render(request, 'reports/summary.html', context)
